import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  type LedgerMetadata,
  LedgerService,
  type PostingLine,
} from '../../ledger/ledger.public.js';
import {
  CASH_ACCOUNTS,
  type CashDeliveredInput,
  type CashLine,
  cashDeliveredLines,
  handoverLines,
  payoutAccruedLines,
  postingRefused,
} from '../domain/cash-postings.js';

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
    const lines = cashDeliveredLines({
      ...input,
      courierId: payment.collectedBy,
      collectedMinor: payment.collectedMinor,
    });
    await this.post(tx, {
      kind: CASH_KINDS.delivered,
      sourceType: 'payment',
      sourceId: payment.id,
      marketId: input.marketId,
      currency: input.currency,
      lines,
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
    await this.post(tx, {
      kind: CASH_KINDS.payout,
      sourceType: 'delivery_assignment',
      sourceId: input.assignmentId,
      marketId: input.marketId,
      currency: input.currency,
      lines: payoutAccruedLines(input.courierId, input.payoutMinor),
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
    await this.post(tx, {
      kind: CASH_KINDS.handover,
      sourceType: 'courier_cash_handover',
      sourceId: input.handoverId,
      marketId: input.marketId,
      currency: input.currency,
      lines: handoverLines(input.courierId, input.amountMinor),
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
    const account = await db.ledgerAccount.findFirst({
      where: {
        code: 'courier_cash_in_hand',
        ownerType: 'COURIER',
        ownerId: courierId,
        marketId,
        currency,
      },
      select: { id: true },
    });
    if (!account) return 0n;
    return (await this.ledger.balance(account.id, db)).balanceMinor;
  }

  private async post(
    tx: TransactionClient,
    p: {
      kind: string;
      sourceType: string;
      sourceId: string;
      marketId: string;
      currency: string;
      lines: CashLine[];
      description: string;
      metadata: LedgerMetadata;
    },
  ): Promise<void> {
    if (p.lines.length === 0) return;
    const lines: PostingLine[] = [];
    for (const l of p.lines) {
      const spec = CASH_ACCOUNTS[l.code];
      const account = await this.ledger.ensureAccount(tx, {
        code: l.code,
        ownerType: spec.owner,
        ownerId: spec.owner === 'PLATFORM' ? null : l.ownerId,
        currency: p.currency,
        marketId: p.marketId,
        normalSide: spec.normalSide,
      });
      lines.push({
        accountId: account.id,
        direction: l.side,
        amountMinor: l.amountMinor,
        currency: p.currency,
      });
    }
    await this.ledger.post(tx, {
      kind: p.kind,
      sourceType: p.sourceType,
      sourceId: p.sourceId,
      marketId: p.marketId,
      lines,
      description: p.description,
      metadata: p.metadata,
    });
  }
}
