import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  PostingService,
  onlinePostingRefused,
  type OnlineCompletedRuleInput,
} from '../../ledger/ledger.public.js';
import type { OnlineCompletedInput } from '../domain/online-postings.js';

/**
 * Writes the online collection postings P1, P2 and P3 through the R1 posting-rule registry
 * (`online.captured`, `online.provider_fee`, `online.order_completed.*`), always inside the
 * caller's business transaction (docs/payment-lifecycle.md §8). Idempotent through the ledger's
 * permanent (source_type, source_id, kind) key. Development rules: not accountant-reviewed.
 */
@Injectable()
export class OnlinePostingsService {
  constructor(private readonly posting: PostingService) {}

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
    await this.posting.record(tx, {
      rule: 'online.captured',
      sourceId: a.attemptId,
      marketId: a.marketId,
      currency: a.currency,
      input: { capturedMinor: a.capturedMinor },
      description: 'Online payment captured',
      metadata: { orderId: a.orderId, paymentId: a.paymentId },
    });
    await this.postProviderFee(tx, a);
  }

  /** P2 alone. A fee that is unknown or zero posts nothing. */
  async postProviderFee(
    tx: TransactionClient,
    a: {
      attemptId: string;
      paymentId: string;
      orderId: string;
      marketId: string;
      currency: string;
      feeMinor: bigint | null;
    },
  ): Promise<void> {
    if (a.feeMinor === null || a.feeMinor <= 0n) return;
    await this.posting.record(tx, {
      rule: 'online.provider_fee',
      sourceId: a.attemptId,
      marketId: a.marketId,
      currency: a.currency,
      input: { feeMinor: a.feeMinor },
      description: 'Online payment provider fee',
      metadata: { orderId: a.orderId, paymentId: a.paymentId },
    });
  }

  /** Whether this payment's completion was recorded as delivered by the store's courier (P3m). */
  async completedByStoreCourier(tx: TransactionClient, paymentId: string): Promise<boolean> {
    const rule = await this.posting.postedRule(tx, 'payment', 'online.order_completed', paymentId);
    return rule === 'online.order_completed.merchant_courier';
  }

  /**
   * P3 or P3m at COMPLETED. The open prepayment is computed per order: the PRIMARY captured amount minus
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
    await this.posting.record(tx, {
      // By who delivered (the caller passes PLATFORM_ONLY for a platform courier), not by the
      // order's configured mode: a store-first order may end up with either.
      rule:
        input.deliveryMode === 'PLATFORM_ONLY'
          ? 'online.order_completed.platform_courier'
          : 'online.order_completed.merchant_courier',
      sourceId: payment.id,
      marketId: input.marketId,
      currency: input.currency,
      // The rule's schema is strict: pass exactly the fields P3 reads (the caller's snapshot also
      // carries cash-only fields).
      input: {
        deliveryMode: input.deliveryMode,
        merchantId: input.merchantId,
        commissionBaseMinor: input.commissionBaseMinor,
        commissionMinor: input.commissionMinor,
        platformDiscountMinor: input.platformDiscountMinor,
        deliveryFeeMinor: input.deliveryFeeMinor,
        serviceFeeMinor: input.serviceFeeMinor,
        taxMinor: input.taxMinor,
        exactPayableMinor: input.exactPayableMinor,
        openPrepaymentMinor: attempt.capturedMinor - (booked?.total ?? 0n),
      } satisfies OnlineCompletedRuleInput,
      description: 'Online order completed',
      metadata: { orderId: input.orderId, attemptId: attempt.id },
    });
  }
}
