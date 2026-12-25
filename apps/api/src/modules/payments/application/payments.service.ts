import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { CashPostingsService } from './cash-postings.service.js';

export interface PaymentView {
  id: string;
  method: 'CASH' | 'ONLINE';
  status: string;
  currency: string;
  expectedMinor: string;
  collectedMinor: string | null;
}

/**
 * Payments (T-PAY-CASH-001; D-005, D-012). Cash only for now: an order creates an EXPECTED
 * obligation for the rounded cash total in the same transaction; cancellation, rejection and
 * expiry void it. Collection is recorded at delivery (Phase 6). Online payments wait for D-018a.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly postings: CashPostingsService,
  ) {}

  async createCashObligation(
    tx: TransactionClient,
    input: { orderId: string; marketId: string; currency: string; expectedMinor: bigint },
  ): Promise<void> {
    await tx.payment.create({
      data: {
        orderId: input.orderId,
        marketId: input.marketId,
        method: 'CASH',
        status: 'EXPECTED',
        currency: input.currency,
        expectedMinor: input.expectedMinor,
      },
    });
  }

  /** The order ended before handover: nothing will be collected (idempotent). */
  async voidCash(tx: TransactionClient, orderId: string, reason: string): Promise<void> {
    const live = await tx.payment.findFirst({ where: { orderId, method: 'CASH' } });
    if (!live || live.status === 'VOIDED') return;
    const updated = await tx.payment.updateMany({
      where: { id: live.id, status: 'EXPECTED', version: live.version },
      data: { status: 'VOIDED', statusReason: reason, version: { increment: 1 } },
    });
    if (updated.count !== 1) {
      throw new DomainError(
        'CONFLICT',
        'PAYMENT_STATE_CONFLICT',
        'The payment changed at the same time. Try again.',
      );
    }
  }

  /** D-015: adjust an uncollected cash obligation in the same transaction as its revision. */
  async reviseExpectedCash(
    tx: TransactionClient,
    orderId: string,
    expectedMinor: bigint,
  ): Promise<void> {
    const changed = await tx.payment.updateMany({
      where: { orderId, method: 'CASH', status: 'EXPECTED' },
      data: { expectedMinor, version: { increment: 1 } },
    });
    if (changed.count !== 1) {
      throw new DomainError(
        'CONFLICT',
        'PAYMENT_STATE_CONFLICT',
        'The cash obligation cannot be revised.',
      );
    }
  }

  /**
   * T-PAY-CASH-002: the courier hands the order over and records the cash kept (after any change
   * returned). Expected and collected stay separate; SHORT and OVER open a discrepancy for review
   * (D-012) and never count as fully paid, never become courier debt automatically.
   */
  /** True when the order is paid online: its courier collects nothing at the door. */
  async isOnlineOrder(tx: TransactionClient, orderId: string): Promise<boolean> {
    return (await tx.payment.count({ where: { orderId, method: 'ONLINE' } })) > 0;
  }

  async recordCashCollection(
    tx: TransactionClient,
    input: {
      orderId: string;
      courierId: string;
      collectedMinor: bigint;
      changeReturnedMinor: bigint | null;
      disputed: boolean;
      /** Whose cash it is (D-012): from the delivery leg of the collecting courier. */
      custody: 'PLATFORM' | 'MERCHANT';
    },
  ): Promise<{ outcome: 'EXACT' | 'SHORT' | 'OVER' | 'DISPUTED' }> {
    const p = await tx.payment.findFirst({
      where: { orderId: input.orderId, method: 'CASH', status: 'EXPECTED' },
    });
    if (!p) {
      throw new DomainError(
        'CONFLICT',
        'PAYMENT_STATE_CONFLICT',
        'There is no open cash payment for this order.',
      );
    }
    if (input.collectedMinor < 0n || input.collectedMinor > 10n ** 15n) {
      throw new DomainError(
        'INVALID_INPUT',
        'INVALID_AMOUNT',
        'The collected amount is not valid.',
      );
    }
    const outcome = input.disputed
      ? 'DISPUTED'
      : input.collectedMinor === p.expectedMinor
        ? 'EXACT'
        : input.collectedMinor < p.expectedMinor
          ? 'SHORT'
          : 'OVER';
    const updated = await tx.payment.updateMany({
      where: { id: p.id, status: 'EXPECTED', version: p.version },
      data: {
        status: 'COLLECTED',
        collectedMinor: input.collectedMinor,
        changeReturnedMinor: input.changeReturnedMinor,
        collectionOutcome: outcome,
        collectedAt: new Date(),
        collectedBy: input.courierId,
        cashCustody: input.custody,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      throw new DomainError(
        'CONFLICT',
        'PAYMENT_STATE_CONFLICT',
        'The payment changed. Try again.',
      );
    }
    if (outcome !== 'EXACT') {
      await tx.cashDiscrepancy.create({
        data: {
          paymentId: p.id,
          custody: input.custody,
          courierId: input.courierId,
          marketId: p.marketId,
          currency: p.currency,
          kind:
            outcome === 'SHORT'
              ? 'CUSTOMER_COLLECTION_SHORTAGE'
              : outcome === 'OVER'
                ? 'OVERPAYMENT_KEPT'
                : 'DISPUTED_COLLECTION',
          expectedMinor: p.expectedMinor,
          collectedMinor: input.collectedMinor,
          differenceMinor: input.collectedMinor - p.expectedMinor,
        },
      });
    }
    return { outcome };
  }

  /** Delivery failed or refused: nothing was collected (D-009). */
  async markCashNotCollected(
    tx: TransactionClient,
    orderId: string,
    reason: string,
  ): Promise<void> {
    await tx.payment.updateMany({
      where: { orderId, method: 'CASH', status: 'EXPECTED' },
      data: { status: 'NOT_COLLECTED', statusReason: reason, version: { increment: 1 } },
    });
  }

  /**
   * A courier's platform cash custody in one market for the exposure limit (D-012): cash in hand plus
   * remittance shortages not resolved yet ("unresolved cash custody"). Declaring a shortage never
   * frees a courier to carry more cash.
   */
  async cashHeldBy(db: TransactionClient, courierId: string, marketId: string): Promise<bigint> {
    const s = await this.cashSummary(db, courierId, marketId);
    return s.heldMinor + s.openShortageMinor;
  }

  /**
   * Cash in one market as payments, handovers and remittance shortages record it: in hand =
   * collected (exact, short and over collections all count) − handed in − declared short. Equals
   * the courier's cash-in-hand account in the books for cash collected since the books exist.
   * Cash a merchant courier holds for their merchant is never counted (D-012).
   */
  async cashSummary(
    db: TransactionClient,
    courierId: string,
    marketId: string,
  ): Promise<{
    collectedMinor: bigint;
    handedInMinor: bigint;
    shortageMinor: bigint;
    heldMinor: bigint;
    openShortageMinor: bigint;
  }> {
    const collected = await db.payment.aggregate({
      where: {
        collectedBy: courierId,
        marketId,
        method: 'CASH',
        status: 'COLLECTED',
        cashCustody: 'PLATFORM',
      },
      _sum: { collectedMinor: true },
    });
    const handed = await db.courierCashHandover.aggregate({
      where: { courierId, marketId },
      _sum: { amountMinor: true },
    });
    const shortages = await db.cashDiscrepancy.groupBy({
      by: ['status'],
      where: { courierId, marketId, kind: 'COURIER_REMITTANCE_SHORTAGE' },
      _sum: { differenceMinor: true },
    });
    const collectedMinor = collected._sum.collectedMinor ?? 0n;
    const handedInMinor = handed._sum.amountMinor ?? 0n;
    let shortageMinor = 0n;
    let openShortageMinor = 0n;
    for (const s of shortages) {
      const amount = -(s._sum.differenceMinor ?? 0n);
      shortageMinor += amount;
      if (s.status !== 'RESOLVED') openShortageMinor += amount;
    }
    return {
      collectedMinor,
      handedInMinor,
      shortageMinor,
      heldMinor: collectedMinor - handedInMinor - shortageMinor,
      openShortageMinor,
    };
  }

  /** Markets in which a courier collected platform cash (for the cash overview). */
  async cashMarketsOf(db: TransactionClient, courierId: string): Promise<string[]> {
    const rows = await db.payment.findMany({
      where: {
        collectedBy: courierId,
        method: 'CASH',
        status: 'COLLECTED',
        cashCustody: 'PLATFORM',
      },
      distinct: ['marketId'],
      select: { marketId: true },
    });
    return rows.map((r) => r.marketId);
  }

  /**
   * Finance records cash a courier handed in (D-012). Never more than the courier holds in that
   * market; serialized per courier so two parallel records cannot exceed it. Append-only; the
   * cash moves from the courier's to the platform's account in the books in the same transaction.
   */
  async recordHandover(
    input: {
      courierId: string;
      marketId: string;
      currency: string;
      amountMinor: bigint;
      note: string | null;
      receivedBy: string;
    },
    tx: TransactionClient,
  ): Promise<{ id: string; heldMinor: bigint }> {
    if (input.amountMinor <= 0n || input.amountMinor > 10n ** 15n) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'Enter a positive amount.');
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('courier-cash:' || ${input.courierId}))`;
    const before = await this.cashSummary(tx, input.courierId, input.marketId);
    if (input.amountMinor > before.heldMinor) {
      throw new DomainError(
        'RULE_VIOLATION',
        'HANDOVER_EXCEEDS_HELD_CASH',
        'This is more than the courier holds in this market.',
        [{ field: 'amountMinor', issue: `held ${before.heldMinor}` }],
      );
    }
    const row = await tx.courierCashHandover.create({
      data: {
        courierId: input.courierId,
        marketId: input.marketId,
        currency: input.currency,
        amountMinor: input.amountMinor,
        receivedBy: input.receivedBy,
        note: input.note,
      },
    });
    await this.postings.postHandover(tx, {
      handoverId: row.id,
      courierId: input.courierId,
      marketId: input.marketId,
      currency: input.currency,
      amountMinor: input.amountMinor,
    });
    return { id: row.id, heldMinor: before.heldMinor - input.amountMinor };
  }

  /**
   * What the customer actually paid (T-ORDER-014): the amount the courier recorded for cash, or
   * the captured amount online. Null when nothing was recorded.
   */
  async paidForOrder(orderId: string, db: TransactionClient = this.prisma): Promise<bigint | null> {
    const p = await db.payment.findFirst({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      select: { method: true, collectedMinor: true, capturedMinor: true },
    });
    if (!p) return null;
    if (p.method === 'CASH') return p.collectedMinor;
    return p.capturedMinor > 0n ? p.capturedMinor : null;
  }

  async forOrder(
    orderId: string,
    db: TransactionClient = this.prisma,
  ): Promise<PaymentView | null> {
    const p = await db.payment.findFirst({ where: { orderId }, orderBy: { createdAt: 'desc' } });
    return p
      ? {
          id: p.id,
          method: p.method,
          status: p.status,
          currency: p.currency,
          expectedMinor: p.expectedMinor.toString(),
          collectedMinor: p.collectedMinor?.toString() ?? null,
        }
      : null;
  }
}
