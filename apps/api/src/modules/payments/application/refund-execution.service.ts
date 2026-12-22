import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutgoingMoneyGate } from '../../outgoing-money/outgoing-money.public.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { providerOperationKey, type PaymentRefundOutcome } from '../domain/payment-provider.js';
import { openCase, recordTransition, type TransitionSource } from './payment-records.js';
import { PaymentRegistryService } from './payment-registry.service.js';
import { RefundsService, type RefundObservation } from './refunds.service.js';

type Prepared =
  | { kind: 'SKIP' }
  | { kind: 'HELD' }
  | { kind: 'UNKNOWN_NOW' }
  | {
      kind: 'CALL';
      providerKey: string;
      call: Parameters<import('../domain/payment-provider.js').PaymentProvider['refund']>[0];
    };

/**
 * `payments.refund-execute` (ADR-0036 §6.1): the provider call of one refund, always OUTSIDE a
 * database transaction, always on the attempt's own provider and the refund's own key
 * (`refund:<id>`). SUCCEEDED comes only from the provider's answer (here, a status read, or the
 * webhook inbox); an ambiguous answer is UNKNOWN with the reserve kept, never a failure.
 */
@Injectable()
export class RefundExecutionService {
  /** Test hook: runs right after the provider answered, before the outcome is committed. */
  afterProviderCall: ((refundId: string) => Promise<void>) | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly refunds: RefundsService,
    private readonly registry: PaymentRegistryService,
    private readonly policies: PolicyResolver,
    private readonly gate: OutgoingMoneyGate,
  ) {}

  async execute(refundId: string): Promise<'EXECUTED' | 'SKIPPED' | 'UNKNOWN' | 'HELD'> {
    // Tx 1: REQUESTED → PROCESSING (R2) and commit BEFORE calling the provider. A redelivery of
    // an already PROCESSING refund goes straight on with the same key.
    const prepared = await this.prisma.$transaction((tx) => this.prepare(tx, refundId));
    if (prepared.kind === 'SKIP') return 'SKIPPED';
    if (prepared.kind === 'HELD') return 'HELD';
    if (prepared.kind === 'UNKNOWN_NOW') return 'UNKNOWN';
    const adapter = this.registry.adapterFor(prepared.providerKey);
    // No adapter means no call was made: leave PROCESSING so the redelivery retries.
    if (!adapter) throw new Error('REFUND_PROVIDER_ADAPTER_MISSING');
    let outcome: PaymentRefundOutcome;
    try {
      outcome = await adapter.refund(prepared.call);
    } catch {
      outcome = { kind: 'UNKNOWN', code: 'PROVIDER_ERROR' };
    }
    if (this.afterProviderCall) await this.afterProviderCall(refundId);
    // Tx 2: apply the outcome.
    return this.prisma.$transaction((tx) => this.finish(tx, refundId, outcome, 'API'));
  }

  private async prepare(tx: TransactionClient, refundId: string): Promise<Prepared> {
    // A cash refund has no attempt and no provider: it is paid by a disbursement (S7).
    const method = await tx.refund.findUnique({
      where: { id: refundId },
      select: { method: true },
    });
    if (method?.method === 'CASH') return { kind: 'SKIP' };
    const { order, payment, attempt, refund } = await this.refunds.lockChainForRefund(tx, refundId);
    if (refund.status !== 'REQUESTED' && refund.status !== 'PROCESSING') return { kind: 'SKIP' };
    if (!attempt.providerPaymentRef) {
      // No provider payment to refund: nothing can have moved. Definitive, never a guess.
      await this.refunds.applyObservation(tx, refundId, {
        kind: 'FAILED',
        source: 'API',
        failureCode: 'NO_PAYMENT_REFERENCE',
      });
      return { kind: 'SKIP' };
    }
    if (refund.status === 'REQUESTED') {
      // Held, not failed: the reserve stays and the sweeper redelivers once the case is resolved.
      if (await this.refunds.hasOpenReviewCase(tx, attempt.id)) return { kind: 'HELD' };
      // Outgoing money is held (ADR-0043): it stays REQUESTED.
      if (!(await this.gate.allows(tx))) return { kind: 'HELD' };
      const moved = await tx.refund.updateMany({
        where: { id: refund.id, status: 'REQUESTED', version: refund.version },
        data: { status: 'PROCESSING', processingStartedAt: order.now, version: { increment: 1 } },
      });
      if (moved.count !== 1) return { kind: 'SKIP' };
      await recordTransition(tx, {
        subjectType: 'REFUND',
        subjectId: refund.id,
        paymentId: payment.id,
        from: 'REQUESTED',
        to: 'PROCESSING',
        actor: { type: 'SYSTEM' },
        source: 'SYSTEM',
        reasonCode: 'PROVIDER_CALL_STARTED',
      });
    } else {
      const startedAt = refund.processingStartedAt ?? refund.updatedAt;
      const ageSeconds = (order.now.getTime() - startedAt.getTime()) / 1000;
      const settings = await this.policies.require(
        'payments.reconciliation',
        { marketId: payment.marketId },
        tx,
      );
      if (ageSeconds >= settings.idempotencyReplayWindowSeconds) {
        // §7.2: a refund create is never replayed outside the window. Reconciliation reads it.
        await this.markUnknown(tx, refundId, 'REPLAY_WINDOW_PASSED', 'SYSTEM');
        return { kind: 'UNKNOWN_NOW' };
      }
      // No new call while held; the age rule above keeps working.
      if (!(await this.gate.allows(tx))) return { kind: 'HELD' };
    }
    return {
      kind: 'CALL',
      providerKey: attempt.providerKey,
      call: {
        refundId: refund.id,
        idempotencyKey: providerOperationKey('refund', refund.id),
        attemptId: attempt.id,
        paymentId: payment.id,
        orderId: payment.orderId,
        marketId: payment.marketId,
        providerConfigId: attempt.providerConfigId,
        providerPaymentRef: attempt.providerPaymentRef,
        money: { amountMinor: refund.amountMinor, currency: refund.currency },
      },
    };
  }

  /** Applies a provider outcome. Exposed so a status read and the call share one code path. */
  async finish(
    tx: TransactionClient,
    refundId: string,
    outcome: PaymentRefundOutcome,
    source: TransitionSource,
  ): Promise<'EXECUTED' | 'SKIPPED' | 'UNKNOWN'> {
    const obs = this.observationFrom(outcome, source);
    if (!obs) {
      await this.markUnknown(
        tx,
        refundId,
        outcome.kind === 'UNKNOWN' ? outcome.code : outcome.kind,
        source,
      );
      return 'UNKNOWN';
    }
    await this.refunds.applyObservation(tx, refundId, obs);
    return 'EXECUTED';
  }

  private observationFrom(
    outcome: PaymentRefundOutcome,
    source: TransitionSource,
  ): RefundObservation | null {
    switch (outcome.kind) {
      case 'SUCCEEDED':
      case 'PENDING':
        return {
          kind: outcome.kind,
          source,
          providerRefundRef: outcome.providerRefundRef,
          amountMinor: outcome.amountMinor,
          currency: outcome.currency,
          livemode: outcome.livemode,
        };
      case 'FAILED':
        return {
          kind: 'FAILED',
          source,
          failureCode: outcome.code,
          ...(outcome.providerRefundRef ? { providerRefundRef: outcome.providerRefundRef } : {}),
        };
      case 'UNSUPPORTED':
        return { kind: 'FAILED', source, failureCode: 'UNSUPPORTED' };
      default:
        return null; // UNKNOWN / NOT_FOUND are not evidence
    }
  }

  /** R5: PROCESSING → UNKNOWN with the reserve kept and a `REFUND_UNKNOWN` case. */
  private async markUnknown(
    tx: TransactionClient,
    refundId: string,
    code: string,
    source: TransitionSource,
  ): Promise<void> {
    const { payment, attempt, refund } = await this.refunds.lockChainForRefund(tx, refundId);
    if (refund.status === 'PROCESSING') {
      await tx.refund.update({
        where: { id: refund.id },
        data: { status: 'UNKNOWN', version: { increment: 1 } },
      });
      await recordTransition(tx, {
        subjectType: 'REFUND',
        subjectId: refund.id,
        paymentId: payment.id,
        from: 'PROCESSING',
        to: 'UNKNOWN',
        actor: { type: 'SYSTEM' },
        source,
        reasonCode: code.slice(0, 64),
      });
    }
    if (refund.status === 'PROCESSING' || refund.status === 'UNKNOWN') {
      await openCase(tx, {
        kind: 'REFUND_UNKNOWN',
        refundId: refund.id,
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: refund.providerConfigId,
        status: 'OPEN',
        evidence: { type: 'REFUND_OUTCOME_UNKNOWN', reason: code.slice(0, 64) },
      });
    }
  }

  /**
   * A provider READ of a refund in flight (PROCESSING or UNKNOWN): by its reference, else by our id
   * among the payment's refunds. It never creates one. `null` when there is nothing to ask with;
   * a failed call throws.
   */
  async readRefund(refundId: string): Promise<PaymentRefundOutcome | null> {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { attempt: true },
    });
    if (
      !refund?.attempt?.providerPaymentRef ||
      (refund.status !== 'PROCESSING' && refund.status !== 'UNKNOWN')
    ) {
      return null;
    }
    const adapter = this.registry.adapterFor(refund.attempt.providerKey);
    if (!adapter) return null;
    return adapter.refundStatus({
      refundId,
      providerPaymentRef: refund.attempt.providerPaymentRef,
      ...(refund.providerRefundRef ? { providerRefundRef: refund.providerRefundRef } : {}),
    });
  }

  /** Applies a status read. Only definitive evidence changes anything; otherwise `null`. */
  async applyRead(refundId: string, outcome: PaymentRefundOutcome, source: TransitionSource) {
    // UNSUPPORTED on a read is not evidence that the refund failed: it changes nothing.
    const obs = outcome.kind === 'UNSUPPORTED' ? null : this.observationFrom(outcome, source);
    if (!obs) return null;
    return this.prisma.$transaction((tx) => this.refunds.applyObservation(tx, refundId, obs));
  }

  async syncRefund(refundId: string, source: TransitionSource = 'SYNC') {
    let outcome: PaymentRefundOutcome | null;
    try {
      outcome = await this.readRefund(refundId);
    } catch {
      return null;
    }
    return outcome ? this.applyRead(refundId, outcome, source) : null;
  }
}
