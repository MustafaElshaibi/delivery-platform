import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { LedgerService, type PostingLine } from '../../ledger/ledger.public.js';
import {
  ONLINE_KINDS,
  type OnlineCompletedInput,
  type OnlineLine,
  capturedLines,
  onlineAccount,
  onlinePostingRefused,
  orderCompletedLines,
  providerFeeLines,
} from '../domain/online-postings.js';

/**
 * Writes the online collection postings P1, P2 and P3 through the ledger, always inside the
 * caller's business transaction (docs/payment-lifecycle.md §8). Idempotent through the ledger's
 * permanent (source_type, source_id, kind) key. Development rules: not accountant-reviewed.
 */
@Injectable()
export class OnlinePostingsService {
  constructor(private readonly ledger: LedgerService) {}

  /** P1 (+ P2 when the fee is known and in the attempt's currency). */
  async postCaptured(
    tx: TransactionClient,
    a: {
      attemptId: string;
      paymentId: string;
      orderId: string;
      marketId: string;
      currency: string;
      capturedMinor: bigint;
      feeMinor: bigint | null;
    },
  ): Promise<void> {
    await this.post(tx, {
      kind: ONLINE_KINDS.captured,
      sourceId: a.attemptId,
      sourceType: 'payment_attempt',
      marketId: a.marketId,
      currency: a.currency,
      lines: capturedLines(a.capturedMinor),
      description: 'Online payment captured',
      metadata: { orderId: a.orderId, paymentId: a.paymentId },
    });
    if (a.feeMinor !== null && a.feeMinor > 0n) {
      await this.post(tx, {
        kind: ONLINE_KINDS.providerFee,
        sourceId: a.attemptId,
        sourceType: 'payment_attempt',
        marketId: a.marketId,
        currency: a.currency,
        lines: providerFeeLines(a.feeMinor),
        description: 'Online payment provider fee',
        metadata: { orderId: a.orderId, paymentId: a.paymentId },
      });
    }
  }

  /**
   * P3 at COMPLETED. The open prepayment is computed per order: the PRIMARY captured amount minus
   * the prepayment refund liability already booked against it (never the platform-wide balance).
   */
  async postCompleted(
    tx: TransactionClient,
    input: Omit<OnlineCompletedInput, 'openPrepaymentMinor'> & {
      orderId: string;
      marketId: string;
      currency: string;
    },
  ): Promise<void> {
    const payment = await tx.payment.findFirst({
      where: { orderId: input.orderId, method: 'ONLINE', status: 'CAPTURED' },
    });
    if (!payment || !payment.primaryAttemptId) {
      throw onlinePostingRefused('no captured online payment for this order');
    }
    const attempt = await tx.paymentAttempt.findUniqueOrThrow({
      where: { id: payment.primaryAttemptId },
    });
    if (payment.marketId !== input.marketId || payment.currency !== input.currency) {
      throw onlinePostingRefused('the payment belongs to another market or currency');
    }
    // The refund liability already booked against the prepayment: the root refunds (P4/P8a) of
    // this attempt in ANY status. A superseding retry never books it twice, and a refund reserved
    // for another liability (an unapplied capture) never reduces this order's prepayment.
    const [booked] = await tx.$queryRaw<{ total: bigint }[]>`
      SELECT COALESCE(SUM(amount_minor), 0)::bigint AS total FROM refunds
       WHERE attempt_id = ${attempt.id}::uuid AND liability = 'PREPAYMENT' AND root_refund_id = id`;
    const lines = orderCompletedLines({
      ...input,
      openPrepaymentMinor: attempt.capturedMinor - (booked?.total ?? 0n),
    });
    await this.post(tx, {
      kind: ONLINE_KINDS.orderCompleted,
      sourceType: 'payment',
      sourceId: payment.id,
      marketId: input.marketId,
      currency: input.currency,
      lines,
      description: 'Online order completed',
      metadata: { orderId: input.orderId, attemptId: attempt.id },
    });
  }

  private async post(
    tx: TransactionClient,
    p: {
      kind: string;
      sourceType: string;
      sourceId: string;
      marketId: string;
      currency: string;
      lines: OnlineLine[];
      description: string;
      metadata: Record<string, string>;
    },
  ): Promise<void> {
    const lines: PostingLine[] = [];
    for (const l of p.lines) {
      const def = onlineAccount(l.code);
      const account = await this.ledger.ensureAccount(tx, {
        code: l.code,
        ownerType: def.owner,
        ownerId: def.owner === 'PLATFORM' ? null : l.ownerId,
        currency: p.currency,
        marketId: p.marketId,
        normalSide: def.normalSide,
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
