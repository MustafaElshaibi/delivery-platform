import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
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
import { countInconclusiveLookup } from '../../../platform/observability/lookup-metrics.js';

type Prepared =
  | { kind: 'SKIP' }
  | { kind: 'HELD' }
  | { kind: 'UNKNOWN_NOW' }
  /** Old enough that the provider may have forgotten the key: ask it before any call. */
  | {
      kind: 'CHECK';
      providerKey: string;
      providerPaymentRef: string;
      version: number;
    }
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
 *
 * Nothing that might be a repeat is sent before the provider was asked (ADR-0043): a refund still
 * REQUESTED once the provider's key window has passed since it was created may have been sent by a
 * database that was later restored, so it is looked up first.
 */
@Injectable()
export class RefundExecutionService {
  /** Test hook: runs right after the provider answered, before the outcome is committed. */
  afterProviderCall: ((refundId: string) => Promise<void>) | undefined;

  /** Refunds whose lookup failure this process has already logged: once, not once per sweep. */
  private readonly unconfirmed = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly refunds: RefundsService,
    private readonly registry: PaymentRegistryService,
    private readonly policies: PolicyResolver,
    private readonly gate: OutgoingMoneyGate,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RefundExecutionService.name);
  }

  /** `UNCONFIRMED` is held too: the provider could not say whether it already made this refund. */
  async execute(
    refundId: string,
  ): Promise<'EXECUTED' | 'SKIPPED' | 'UNKNOWN' | 'HELD' | 'UNCONFIRMED'> {
    // Tx 1: REQUESTED → PROCESSING (R2) and commit BEFORE calling the provider. A redelivery of
    // an already PROCESSING refund goes straight on with the same key.
    let prepared = await this.prisma.$transaction((tx) => this.prepare(tx, refundId));
    if (prepared.kind === 'CHECK') {
      const { version } = prepared;
      const found = await this.lookUp(refundId, prepared.providerKey, prepared.providerPaymentRef);
      if (
        found.kind === 'SUCCEEDED' ||
        found.kind === 'PENDING' ||
        (found.kind === 'FAILED' && found.providerRefundRef)
      ) {
        this.unconfirmed.delete(refundId);
        return this.prisma.$transaction((tx) => this.recordFound(tx, refundId, version, found));
      }
      if (found.kind !== 'NOT_FOUND') {
        this.logUnconfirmed(refundId, found.kind === 'UNKNOWN' ? found.code : found.kind);
        return 'UNCONFIRMED';
      }
      this.unconfirmed.delete(refundId);
      // Gate, state and version again: the lookup ran outside any transaction.
      prepared = await this.prisma.$transaction((tx) => this.prepare(tx, refundId, { version }));
    }
    if (prepared.kind === 'SKIP') return 'SKIPPED';
    if (prepared.kind === 'HELD') return 'HELD';
    if (prepared.kind === 'UNKNOWN_NOW') return 'UNKNOWN';
    if (prepared.kind === 'CHECK') throw new Error('REFUND_CHECK_REPEATED');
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

  private async lookUp(
    refundId: string,
    providerKey: string,
    providerPaymentRef: string,
  ): Promise<PaymentRefundOutcome> {
    const adapter = this.registry.adapterFor(providerKey);
    if (!adapter) throw new Error('REFUND_PROVIDER_ADAPTER_MISSING');
    try {
      return await adapter.refundStatus({ refundId, providerPaymentRef });
    } catch {
      return { kind: 'UNKNOWN', code: 'PROVIDER_ERROR' };
    }
  }

  private logUnconfirmed(refundId: string, reason: string): void {
    countInconclusiveLookup('refund');
    if (this.unconfirmed.has(refundId)) return;
    if (this.unconfirmed.size >= 10_000) this.unconfirmed.clear();
    this.unconfirmed.add(refundId);
    this.logger.warn(
      { refundId, code: 'REFUND_LOOKUP_INCONCLUSIVE', reason: reason.slice(0, 64) },
      'Refund held: the provider could not say whether it already made it',
    );
  }

  /**
   * The provider already holds this refund: recorded as such and its answer applied, without a
   * refund call. It moves no money, so a hold placed meanwhile does not stop it.
   */
  private async recordFound(
    tx: TransactionClient,
    refundId: string,
    version: number,
    found: PaymentRefundOutcome,
  ): Promise<'EXECUTED' | 'SKIPPED' | 'UNKNOWN'> {
    const { payment, refund } = await this.refunds.lockChainForRefund(tx, refundId);
    if (refund.status !== 'REQUESTED' || refund.version !== version) return 'SKIPPED';
    const moved = await tx.refund.updateMany({
      where: { id: refund.id, status: 'REQUESTED', version },
      // Dated from creation: a refund found this way is past the window for any further call.
      data: {
        status: 'PROCESSING',
        processingStartedAt: refund.createdAt,
        version: { increment: 1 },
      },
    });
    if (moved.count !== 1) return 'SKIPPED';
    await recordTransition(tx, {
      subjectType: 'REFUND',
      subjectId: refund.id,
      paymentId: payment.id,
      from: 'REQUESTED',
      to: 'PROCESSING',
      actor: { type: 'SYSTEM' },
      source: 'SYSTEM',
      reasonCode: 'FOUND_AT_PROVIDER',
    });
    return this.finish(tx, refundId, found, 'SYNC');
  }

  private async prepare(
    tx: TransactionClient,
    refundId: string,
    checked?: { version: number },
  ): Promise<Prepared> {
    // A cash refund has no attempt and no provider: it is paid by a disbursement (S7).
    const method = await tx.refund.findUnique({
      where: { id: refundId },
      select: { method: true },
    });
    if (method?.method === 'CASH') return { kind: 'SKIP' };
    const { order, payment, attempt, refund } = await this.refunds.lockChainForRefund(tx, refundId);
    if (refund.status !== 'REQUESTED' && refund.status !== 'PROCESSING') return { kind: 'SKIP' };
    // After a lookup: anything that changed meanwhile means another worker has this refund.
    if (checked && (refund.status !== 'REQUESTED' || refund.version !== checked.version)) {
      return { kind: 'SKIP' };
    }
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
      if (!checked) {
        const settings = await this.policies.require(
          'payments.reconciliation',
          { marketId: payment.marketId },
          tx,
        );
        const ageSeconds = (order.now.getTime() - refund.createdAt.getTime()) / 1000;
        if (ageSeconds >= settings.idempotencyReplayWindowSeconds) {
          return {
            kind: 'CHECK',
            providerKey: attempt.providerKey,
            providerPaymentRef: attempt.providerPaymentRef,
            version: refund.version,
          };
        }
      }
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
      // The provider already holds it: its webhook or a status read finishes it.
      if (refund.providerRefundRef) return { kind: 'SKIP' };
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
