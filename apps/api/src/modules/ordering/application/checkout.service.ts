import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { AddressQueries } from '../../customers/customers.public.js';
import {
  type PaymentMethodValue,
  type QuoteRequest,
  QuoteService,
  type QuoteView,
} from '../../pricing/pricing.public.js';
import { CartService } from './cart.service.js';
import { CashOrderLimits } from './cash-order-limits.service.js';
import { LaterOrderRules } from './later-order-rules.js';

export const addressNotFound = () =>
  new DomainError('NOT_FOUND', 'ADDRESS_NOT_FOUND', 'This address does not exist.');

/** Builds quote requests from the customer's own cart and saved address (never client totals). */
@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly carts: CartService,
    private readonly addresses: AddressQueries,
    private readonly quotes: QuoteService,
    private readonly cashLimits: CashOrderLimits,
    private readonly later: LaterOrderRules,
  ) {}

  async request(
    db: TransactionClient,
    customerId: string,
    input: { addressId: string; paymentMethod: PaymentMethodValue; promoCode?: string | null },
  ): Promise<QuoteRequest> {
    const cart = await this.carts.selections(customerId, db);
    if (!cart) throw new DomainError('RULE_VIOLATION', 'CART_EMPTY', 'The cart is empty.');
    const address = await this.addresses.snapshotFor(db, customerId, input.addressId);
    if (!address) throw addressNotFound();
    return {
      customerId,
      storeId: cart.storeId,
      address: {
        addressId: address.addressId,
        location: address.location,
        marketId: address.marketId,
      },
      paymentMethod: input.paymentMethod,
      lines: cart.lines,
      promoCode: input.promoCode ?? null,
      // For first-order offers: ended-before-handover orders do not count (ADR-0048).
      firstOrder:
        (await db.order.count({
          where: { customerId, status: { notIn: ['CANCELLED', 'REJECTED', 'EXPIRED'] } },
        })) === 0,
    };
  }

  async quote(
    customerId: string,
    input: {
      addressId: string;
      paymentMethod: PaymentMethodValue;
      promoCode?: string | null;
      windowStartsAt?: string | Date | null;
    },
  ): Promise<QuoteView> {
    const request = {
      ...(await this.request(this.prisma, customerId, input)),
      windowStartsAt: input.windowStartsAt ? new Date(input.windowStartsAt) : null,
    };
    // Told early for the customer's sake; placement decides again, under the customer lock.
    return this.quotes.create(request, async (tx, priced) => {
      if (priced.window) {
        await this.later.assertRoom(tx, priced.storeId, priced.window);
        await this.later.assertCashEligible(tx, customerId, priced.window);
      }
      if (priced.paymentMethod === 'CASH') await this.cashLimits.assert(tx, customerId, priced);
    });
  }
}
