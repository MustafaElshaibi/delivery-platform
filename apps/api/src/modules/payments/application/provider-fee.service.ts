import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import {
  CAPTURE_FEE_FOLLOWUP_EVENT,
  captureIdentityMatches,
  type CaptureReport,
  decideLateFee,
} from '../domain/capture-fee.js';
import { OnlinePostingsService } from './online-postings.service.js';
import { openCase, resolveCases } from './payment-records.js';
import { PaymentRegistryService } from './payment-registry.service.js';

type Attempt = NonNullable<Awaited<ReturnType<TransactionClient['paymentAttempt']['findUnique']>>>;

export interface LateFeeReport extends CaptureReport {
  amountMinor?: bigint;
  providerPaymentRef?: string;
  fee?: { amountMinor: bigint; currency: string };
}

/**
 * The provider's fee of an applied capture (docs/payment-lifecycle.md §4.7). Everything here runs in
 * the caller's transaction, which holds the order, payment and attempt locks. A fee is recorded
 * once, in the attempt's currency, and P2 is posted only for money the books already hold: a
 * PRIMARY capture (P1) or an unapplied capture (P10 or P11a; D-060).
 */
@Injectable()
export class ProviderFeeService {
  constructor(
    private readonly postings: OnlinePostingsService,
    private readonly outbox: OutboxWriter,
    private readonly registry: PaymentRegistryService,
  ) {}

  /** A report of the SAME provider payment of a CAPTURED attempt that carries a fee. */
  async applyLateFee(
    tx: TransactionClient,
    attempt: Attempt,
    report: LateFeeReport,
  ): Promise<void> {
    const fee = report.fee;
    if (!fee) return;
    const caseBase = {
      attemptId: attempt.id,
      paymentId: attempt.paymentId,
      providerConfigId: attempt.providerConfigId,
    };
    const identityOk =
      report.amountMinor === attempt.capturedMinor &&
      captureIdentityMatches({ ...attempt, attemptId: attempt.id }, report);
    if (!identityOk) {
      await openCase(tx, {
        ...caseBase,
        kind: 'STATE_CONFLICT',
        status: 'ESCALATED',
        evidence: { type: 'FEE_IDENTITY_MISMATCH', ref: report.providerPaymentRef ?? null },
      });
      return;
    }
    switch (decideLateFee(attempt, fee, attempt.currency)) {
      case 'DIFFERENT':
        await openCase(tx, {
          ...caseBase,
          kind: 'STATE_CONFLICT',
          status: 'ESCALATED',
          evidence: {
            type: 'FEE_DIFFERS',
            ref: report.providerPaymentRef ?? null,
            amountMinor: fee.amountMinor.toString(),
            currency: fee.currency.toUpperCase(),
            recordedAmountMinor: attempt.feeMinor!.toString(),
            recordedCurrency: attempt.feeCurrency!,
          },
        });
        return;
      case 'FOREIGN_CURRENCY':
        await this.foreignCurrency(tx, attempt, fee);
        return;
      case 'RECORD': {
        const recorded = await tx.paymentAttempt.updateMany({
          where: { id: attempt.id, status: 'CAPTURED', feeMinor: null },
          data: { feeMinor: fee.amountMinor, feeCurrency: attempt.currency },
        });
        if (recorded.count !== 1) return;
        await this.postIfBooked(tx, { ...attempt, feeMinor: fee.amountMinor });
        await resolveCases(tx, {
          subjectType: 'ATTEMPT',
          subjectId: attempt.id,
          kinds: ['FEE_NOT_REPORTED'],
          resolution: 'PROVIDER_CONFIRMED',
        });
        return;
      }
      default:
        return; // SAME or UNUSABLE: nothing new is known
    }
  }

  /**
   * A fee in another currency: one case for the attempt, ever, and no more follow-up reads (the
   * provider has answered). Nothing is recorded or posted (D-004).
   */
  async foreignCurrency(
    tx: TransactionClient,
    attempt: Attempt,
    fee: { amountMinor: bigint; currency: string },
  ): Promise<void> {
    await this.endFollowUp(tx, attempt.id);
    const reported = await tx.paymentReconciliationCase.count({
      where: { kind: 'FEE_CURRENCY_MISMATCH', subjectType: 'ATTEMPT', subjectId: attempt.id },
    });
    if (reported > 0) return;
    await openCase(tx, {
      kind: 'FEE_CURRENCY_MISMATCH',
      attemptId: attempt.id,
      paymentId: attempt.paymentId,
      providerConfigId: attempt.providerConfigId,
      status: 'OPEN',
      evidence: {
        type: 'FEE_CURRENCY',
        currency: fee.currency,
        amountMinor: fee.amountMinor.toString(),
      },
    });
  }

  /**
   * P2 for the fee recorded on the attempt, if the capture it belongs to is in the books. For an
   * unapplied capture that means P10: its automatic refund is written in the same savepoint, so
   * the refund row is the record that P10 exists. Idempotent through the ledger key.
   */
  async postIfBooked(tx: TransactionClient, attempt: Attempt): Promise<void> {
    if (attempt.feeMinor === null) return;
    const unapplied = attempt.captureRole === 'UNAPPLIED';
    if (unapplied && !(await this.unappliedBooked(tx, attempt.id))) return;
    await this.postings.postProviderFee(tx, {
      attemptId: attempt.id,
      paymentId: attempt.paymentId,
      orderId: attempt.orderId,
      marketId: attempt.marketId,
      currency: attempt.currency,
      feeMinor: attempt.feeMinor,
    });
    if (unapplied) await this.endFollowUp(tx, attempt.id);
  }

  /** Queues a provider read after a capture was applied without a fee, when one is expected. */
  async requestFollowUp(tx: TransactionClient, attempt: Attempt): Promise<void> {
    if (attempt.feeMinor !== null || !attempt.providerPaymentRef) return;
    if (!this.registry.adapterFor(attempt.providerKey)?.capabilities.reportsFee) return;
    if (attempt.captureRole === 'UNAPPLIED' && !(await this.unappliedBooked(tx, attempt.id))) {
      return;
    }
    await this.outbox.append(tx, {
      eventType: CAPTURE_FEE_FOLLOWUP_EVENT,
      aggregateType: 'payment_attempt',
      aggregateId: attempt.id,
      payload: { attemptId: attempt.id },
    });
  }

  async endFollowUp(tx: TransactionClient, attemptId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE payment_attempts SET fee_followup_ended_at = COALESCE(fee_followup_ended_at, now())
       WHERE id = ${attemptId}::uuid`;
  }

  /** P10 or P11a is in the books: each is written with its automatic refund, in one savepoint. */
  private async unappliedBooked(tx: TransactionClient, attemptId: string): Promise<boolean> {
    const booked = await tx.refund.count({
      where: {
        triggerKey: `unapplied:${attemptId}`,
        liability: { in: ['UNAPPLIED_IDENTIFIED', 'UNAPPLIED_RECEIPT'] },
      },
    });
    return booked > 0;
  }
}
