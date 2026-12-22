import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { PolicyResolver, type PolicyValue } from '../../configuration/configuration.public.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import { AccountQueries } from '../../identity/identity.public.js';
import { type PricedQuote, QuoteService } from '../../pricing/pricing.public.js';
import { isEstablishedCustomer } from '../domain/customer-standing.js';

export interface CustomerStanding {
  policy: PolicyValue<'customer.cash_orders'>;
  established: boolean;
}

/**
 * D-021's optional value and frequency limits for cash orders (policies
 * `customer.cash_value_limit` and `customer.cash_frequency_limit`, both off until set). Checked at
 * the quote and again, authoritatively, at placement. A later change to an accepted order's total
 * is never refused or cancelled because of them.
 */
@Injectable()
export class CashOrderLimits {
  constructor(
    private readonly policies: PolicyResolver,
    private readonly accounts: AccountQueries,
    private readonly deliveries: DeliveryService,
    private readonly quotes: QuoteService,
  ) {}

  /** D-021 "established customer" (policy `customer.cash_orders`). */
  async standing(
    db: TransactionClient,
    customerId: string,
    marketId: string,
  ): Promise<CustomerStanding> {
    const [policy, account, completed, clock] = await Promise.all([
      this.policies.require('customer.cash_orders', { marketId }, db),
      this.accounts.contact(customerId, db),
      db.order.count({ where: { customerId, status: 'COMPLETED' } }),
      db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`,
    ]);
    if (!account) throw new Error(`customer ${customerId} has no account`);
    return {
      policy,
      established: isEstablishedCustomer(policy, {
        completedOrders: completed,
        accountCreatedAt: account.createdAt,
        now: clock[0]!.now,
      }),
    };
  }

  /** Throws when the server's own total or the customer's recent cash orders are over a limit. */
  async assert(db: TransactionClient, customerId: string, priced: PricedQuote): Promise<void> {
    await this.assertValue(db, customerId, priced);
    await this.assertFrequency(db, customerId, priced);
  }

  private async assertValue(
    db: TransactionClient,
    customerId: string,
    priced: PricedQuote,
  ): Promise<void> {
    const limits = await this.policies.get(
      'customer.cash_value_limit',
      { marketId: priced.marketId },
      db,
    );
    if (!limits?.newMaxPayable) return;
    const { established } = await this.standing(db, customerId, priced.marketId);
    const limit = established ? limits.establishedMaxPayable : limits.newMaxPayable;
    if (!limit) return;
    // Writes require the market currency, which never changes: never compare across currencies.
    if (limit.currency !== priced.currency) {
      throw new Error(`cash value limit of market ${priced.marketId} is in another currency`);
    }
    if (priced.components.payable.minor <= BigInt(limit.amountMinor)) return;
    throw await this.refusal(
      db,
      priced,
      'CASH_ORDER_VALUE_LIMIT',
      'This total is above the limit for paying cash.',
    );
  }

  private async assertFrequency(
    db: TransactionClient,
    customerId: string,
    priced: PricedQuote,
  ): Promise<void> {
    const limit = await this.policies.get(
      'customer.cash_frequency_limit',
      { marketId: priced.marketId },
      db,
    );
    if (limit?.maxOrders === undefined || limit.windowHours === undefined) return;
    if (
      (await this.countedOrders(db, customerId, priced.marketId, limit.windowHours)) <
      limit.maxOrders
    ) {
      return;
    }
    throw await this.refusal(
      db,
      priced,
      'CASH_ORDER_FREQUENCY_LIMIT',
      'The number of cash orders for this period has been reached. Try again later.',
    );
  }

  /**
   * Cash orders of this customer in this market placed within the window, except those the
   * merchant, courier or platform ended (D-021: failures of others never count). Counted:
   * PLACED, ACCEPTED, PREPARING, READY and COMPLETED; CANCELLED by the customer
   * (CUSTOMER_REQUEST, unless the store had reported a missing item, or CUSTOMER_ASKED_SUPPORT
   * with no other party responsible); FULFILLMENT_FAILED only once confirmed customer-caused.
   * Not counted either: an order whose delivery failed and still awaits that confirmation.
   * Not counted: REJECTED, EXPIRED and every other cancellation or failure.
   */
  private async countedOrders(
    db: TransactionClient,
    customerId: string,
    marketId: string,
    windowHours: number,
  ): Promise<number> {
    const found = await db.$queryRaw<{ id: string; failed: boolean; since: Date }[]>`
      SELECT o.id, o.status = 'FULFILLMENT_FAILED' AS failed,
             now() - make_interval(hours => ${windowHours}) AS since
        FROM orders o
       WHERE o.customer_id = ${customerId}::uuid
         AND o.market_id = ${marketId}::uuid
         AND o.payment_method = 'CASH'
         AND o.placed_at > now() - make_interval(hours => ${windowHours})
         AND (o.status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'COMPLETED',
                           'FULFILLMENT_FAILED')
              OR (o.status = 'CANCELLED' AND o.closed_reason = 'CUSTOMER_REQUEST'
                  AND NOT EXISTS (SELECT 1 FROM order_amendments a WHERE a.order_id = o.id)
                  AND NOT EXISTS (SELECT 1 FROM order_revisions r WHERE r.order_id = o.id))
              OR (o.status = 'CANCELLED' AND o.closed_reason = 'CUSTOMER_ASKED_SUPPORT'
                  AND EXISTS (SELECT 1 FROM order_cancellations c
                               WHERE c.order_id = o.id
                                 AND c.responsible_party IN ('CUSTOMER', 'UNDETERMINED'))))`;
    // A reported delivery failure leaves the order READY until support resolves it.
    const delivery = await this.deliveries.statusByOrder(
      found.filter((r) => !r.failed).map((r) => r.id),
      db,
    );
    const rows = found.filter((r) => r.failed || delivery.get(r.id) !== 'FAILED');
    const failed = rows.filter((r) => r.failed);
    const customerCaused = failed.length
      ? await this.deliveries.customerFaultIncidents(
          db,
          failed.map((r) => r.id),
          { since: failed[0]!.since, resolvedAfter: null },
        )
      : 0;
    return rows.length - failed.length + customerCaused;
  }

  private async refusal(
    db: TransactionClient,
    priced: PricedQuote,
    code: string,
    message: string,
  ): Promise<DomainError> {
    const online = await this.quotes.onlineAvailable(db, priced);
    return new DomainError(
      'RULE_VIOLATION',
      code,
      message,
      online ? [{ field: 'alternative', issue: 'ONLINE' }] : [],
    );
  }
}
