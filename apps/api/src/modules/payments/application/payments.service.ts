import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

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
  constructor(private readonly prisma: PrismaService) {}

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

  /**
   * T-PAY-CASH-002: the courier hands the order over and records the cash kept (after any change
   * returned). Expected and collected stay separate; SHORT and OVER open a discrepancy for review
   * (D-012) and never count as fully paid, never become courier debt automatically.
   */
  async recordCashCollection(
    tx: TransactionClient,
    input: {
      orderId: string;
      courierId: string;
      collectedMinor: bigint;
      changeReturnedMinor: bigint | null;
      disputed: boolean;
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

  /** Cash collected for these orders (courier cash in hand, D-012), in minor units. */
  async collectedCash(db: TransactionClient, orderIds: readonly string[]): Promise<bigint> {
    if (orderIds.length === 0) return 0n;
    const agg = await db.payment.aggregate({
      where: { orderId: { in: [...orderIds] }, method: 'CASH', status: 'COLLECTED' },
      _sum: { collectedMinor: true },
    });
    return agg._sum.collectedMinor ?? 0n;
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
