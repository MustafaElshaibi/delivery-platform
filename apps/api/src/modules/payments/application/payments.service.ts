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
