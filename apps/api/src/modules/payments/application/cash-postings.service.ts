import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  type CashDeliveredInput,
  LedgerService,
  type MerchantCourierDeliveredInput,
  postingRefused,
  PostingService,
} from '../../ledger/ledger.public.js';

/** Ledger kinds and source types of the cash custody postings (part of the duplicate barrier). */
export const CASH_KINDS = {
  delivered: 'cash.delivery_collected',
  payout: 'courier.payout_accrued',
  handover: 'cash.handover_received',
} as const;

/**
 * Writes the cash custody postings (T-PAY-CASH-003) through the ledger, always inside the caller's
 * business transaction, so a delivery, its book entries and its courier pay commit together.
 * Each posting is recorded once per source (the ledger's permanent unique key), so a replayed
 * request or event never posts twice. Development posting rules: not reviewed by an accountant,
 * not for real money (D-013).
 */
@Injectable()
export class CashPostingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly postings: PostingService,
  ) {}

  /**
   * At COMPLETED (called by ordering, which owns the financial snapshot): the cash the courier
   * kept, what the merchant is owed, platform revenue, rounding and any collection difference.
   */
  async postCashDelivered(
    tx: TransactionClient,
    input: Omit<CashDeliveredInput, 'collectedMinor' | 'courierId'> & {
      orderId: string;
      marketId: string;
      currency: string;
    },
  ): Promise<void> {
    const payment = await tx.payment.findFirst({
      where: { orderId: input.orderId, method: 'CASH', status: 'COLLECTED' },
    });
    if (!payment || payment.collectedMinor === null || !payment.collectedBy) {
      throw postingRefused('no collected cash payment for this order');
    }
    if (payment.marketId !== input.marketId || payment.currency !== input.currency) {
      throw postingRefused('the payment belongs to another market or currency');
    }
    if (payment.cashCustody !== 'PLATFORM') {
      throw postingRefused('this cash is not in platform custody');
    }
    const { orderId: _orderId, marketId, currency, ...snapshot } = input;
    await this.postings.record(tx, {
      rule: 'cash.delivery_collected.platform_courier',
      sourceId: payment.id,
      marketId,
      currency,
      input: {
        ...snapshot,
        courierId: payment.collectedBy,
        collectedMinor: payment.collectedMinor,
      },
      description: 'Cash delivery collected (platform courier)',
      metadata: {
        orderId: input.orderId,
        courierId: payment.collectedBy,
        outcome: payment.collectionOutcome ?? null,
        disputed: payment.collectionOutcome === 'DISPUTED',
        expectedMinor: payment.expectedMinor.toString(),
        collectedMinor: payment.collectedMinor.toString(),
      },
    });
  }

  /**
   * At COMPLETED, delivered by the merchant's own courier (N6, settlement-lifecycle §3.1): the
   * merchant holds the cash, so the books record only what the platform is owed (commission and
   * rounding) and what it owes (its discount). No courier account, and the collection difference,
   * if any, is between the courier and the merchant (D-012). The ledger key is shared with the
   * platform-courier rule: exactly one collection posting per payment.
   */
  async postCashDeliveredByMerchant(
    tx: TransactionClient,
    input: MerchantCourierDeliveredInput & {
      orderId: string;
      marketId: string;
      currency: string;
    },
  ): Promise<void> {
    const payment = await tx.payment.findFirst({
      where: { orderId: input.orderId, method: 'CASH', status: 'COLLECTED' },
    });
    if (!payment || !payment.collectedBy) {
      throw postingRefused('no collected cash payment for this order');
    }
    if (payment.marketId !== input.marketId || payment.currency !== input.currency) {
      throw postingRefused('the payment belongs to another market or currency');
    }
    if (payment.cashCustody !== 'MERCHANT') {
      throw postingRefused('this cash is not in merchant custody');
    }
    const { orderId, marketId, currency, ...snapshot } = input;
    await this.postings.record(tx, {
      rule: 'cash.delivery_collected.merchant_courier',
      sourceId: payment.id,
      marketId,
      currency,
      input: snapshot,
      description: "Cash delivery collected (merchant's courier)",
      metadata: {
        orderId,
        courierId: payment.collectedBy,
        outcome: payment.collectionOutcome ?? null,
        expectedMinor: payment.expectedMinor.toString(),
        collectedMinor: payment.collectedMinor?.toString() ?? '0',
      },
    });
  }

  /** At delivery: the pay fixed on the assignment is owed to the courier (skipped when 0 or none). */
  async postPayoutAccrued(
    tx: TransactionClient,
    input: {
      assignmentId: string;
      deliveryId: string;
      courierId: string;
      marketId: string;
      currency: string;
      payoutMinor: bigint | null;
    },
  ): Promise<void> {
    if (input.payoutMinor === null || input.payoutMinor === 0n) return;
    await this.postings.record(tx, {
      rule: 'courier.payout_accrued',
      sourceId: input.assignmentId,
      marketId: input.marketId,
      currency: input.currency,
      input: { courierId: input.courierId, payoutMinor: input.payoutMinor },
      description: 'Courier pay earned (delivered)',
      metadata: { deliveryId: input.deliveryId, courierId: input.courierId },
    });
  }

  /** Finance received cash from a courier. */
  async postHandover(
    tx: TransactionClient,
    input: {
      handoverId: string;
      courierId: string;
      marketId: string;
      currency: string;
      amountMinor: bigint;
    },
  ): Promise<void> {
    await this.postings.record(tx, {
      rule: 'cash.handover_received',
      sourceId: input.handoverId,
      marketId: input.marketId,
      currency: input.currency,
      input: { courierId: input.courierId, amountMinor: input.amountMinor },
      description: 'Courier cash handed in',
      metadata: { courierId: input.courierId },
    });
  }

  /**
   * Balance of a courier's cash-in-hand account in the books (0 when it does not exist yet), for
   * reconciliation against the cash recorded on payments and handovers.
   */
  async courierCashInBooks(
    courierId: string,
    marketId: string,
    currency: string,
    db: TransactionClient = this.prisma,
  ): Promise<bigint> {
    return this.ledger.balanceOf(
      {
        code: 'courier_cash_in_hand',
        ownerType: 'COURIER',
        ownerId: courierId,
        marketId,
        currency,
      },
      db,
    );
  }
}
