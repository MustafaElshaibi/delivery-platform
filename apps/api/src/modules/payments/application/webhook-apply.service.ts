import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import {
  errorClass,
  projectAllowed,
  webhookBackoffSeconds,
  type WebhookProjection,
} from '../domain/webhook-event.js';
import { OnlinePaymentsService } from './online-payments.service.js';
import { RefundsService } from './refunds.service.js';
import type { MappedWebhook } from './webhook-adapter.port.js';
import { WEBHOOK_EVENT_AGGREGATE, WEBHOOK_RECEIVED_EVENT } from './webhook-inbox.service.js';
import { WebhookVerifierRegistry } from './webhook-verifier.registry.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ClaimedEvent {
  id: string;
  provider_config_id: string;
  provider_key: string;
  provider_event_id: string;
  event_type: string;
  livemode: boolean;
  provider_account_ref: string | null;
  payload: unknown;
  attempts: number;
}

export type WebhookOutcome = 'PROCESSED' | 'IGNORED' | 'DEFERRED' | 'FAILED' | 'DEAD' | 'SKIPPED';

/**
 * Applies stored webhook events (ADR-0036 §5.2). Database only: it never calls the provider, a
 * needed read becomes a reconciliation case. The row lock taken by the claim is the lease for the
 * length of the transaction (`SKIP LOCKED`: a second worker skips the row and the sweep covers
 * it). A failure inside the apply is rolled back to a savepoint, so the event can record the
 * failed attempt and its backoff while the outbox marker still commits.
 */
@Injectable()
export class WebhookApplyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adapters: WebhookVerifierRegistry,
    private readonly online: OnlinePaymentsService,
    private readonly refunds: RefundsService,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WebhookApplyService.name);
  }

  async process(tx: TransactionClient, eventId: string): Promise<WebhookOutcome> {
    const rows = await tx.$queryRaw<ClaimedEvent[]>`
      SELECT id, provider_config_id, provider_key, provider_event_id, event_type, livemode,
             provider_account_ref, payload, attempts
        FROM payment_webhook_events
       WHERE id = ${eventId}::uuid AND status IN ('RECEIVED', 'DEFERRED', 'FAILED')
         AND next_attempt_at <= now()
         FOR UPDATE SKIP LOCKED`;
    const event = rows[0];
    // Already processed, not yet due, or leased by another worker: nothing to do here.
    if (!event) return 'SKIPPED';

    const adapter = this.adapters.get(event.provider_key);
    if (event.payload === null || typeof event.payload !== 'object') {
      // Evidence that may still move money is never silently dropped: a person decides.
      await this.kill(tx, event, 'PAYLOAD_ERASED');
      return 'DEAD';
    }
    if (!adapter) {
      await this.finish(tx, event.id, 'IGNORED', 'NO_ADAPTER');
      return 'IGNORED';
    }
    const projection: WebhookProjection = projectAllowed(event.payload as Record<string, unknown>);
    const mapped = adapter.toObservation({
      eventType: event.event_type,
      livemode: event.livemode,
      accountRef: event.provider_account_ref,
      projection,
    });
    if (mapped.kind === 'IGNORED') {
      await this.finish(tx, event.id, 'IGNORED', 'UNHANDLED_TYPE');
      return 'IGNORED';
    }

    if (mapped.kind === 'REFUND') return this.processRefund(tx, event, mapped);

    // The attempt is looked up outside the savepoint: a lookup failure aborts the transaction.
    const attempt = await this.findAttempt(tx, event.provider_config_id, mapped.match);
    if (!attempt) return this.retryOrDie(tx, event, 'UNMATCHED_ATTEMPT');

    await tx.$executeRawUnsafe('SAVEPOINT webhook_apply');
    let result: Awaited<ReturnType<OnlinePaymentsService['applyProviderObservation']>>;
    try {
      result = await this.online.applyProviderObservation(tx, attempt, {
        ...mapped.observation,
        source: 'WEBHOOK',
        providerEventId: event.provider_event_id,
      });
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT webhook_apply');
    } catch (error) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT webhook_apply');
      this.logger.warn(
        { eventId: event.id, errorClass: errorClass(error) },
        'Payment webhook processing failed; will retry',
      );
      return this.retryOrDie(tx, event, `ERROR:${errorClass(error)}`);
    }
    await this.finish(
      tx,
      event.id,
      'PROCESSED',
      result.captureRole === 'UNAPPLIED' ? 'UNAPPLIED' : result.outcome,
      attempt,
    );
    return 'PROCESSED';
  }

  /** S4: evidence about a refund goes through the one function that may settle it. */
  private async processRefund(
    tx: TransactionClient,
    event: ClaimedEvent,
    mapped: Extract<MappedWebhook, { kind: 'REFUND' }>,
  ): Promise<WebhookOutcome> {
    const scope = { providerConfigId: event.provider_config_id };
    const { refundId, providerRefundRef } = mapped.match;
    let refund =
      refundId && UUID.test(refundId)
        ? await tx.refund.findFirst({ where: { id: refundId, ...scope }, select: { id: true } })
        : null;
    if (!refund && providerRefundRef) {
      refund = await tx.refund.findFirst({
        where: { providerRefundRef, ...scope },
        select: { id: true },
      });
    }
    // The provider may report before our own response was stored: retried until it matches.
    if (!refund) return this.retryOrDie(tx, event, 'UNMATCHED_ATTEMPT');
    await tx.$executeRawUnsafe('SAVEPOINT webhook_refund_apply');
    try {
      await this.refunds.applyObservation(tx, refund.id, {
        ...mapped.observation,
        source: 'WEBHOOK',
        providerEventId: event.provider_event_id,
      });
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT webhook_refund_apply');
    } catch (error) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT webhook_refund_apply');
      this.logger.warn(
        { eventId: event.id, errorClass: errorClass(error) },
        'Refund webhook processing failed; will retry',
      );
      return this.retryOrDie(tx, event, `ERROR:${errorClass(error)}`);
    }
    await tx.$executeRaw`
      UPDATE payment_webhook_events
         SET status = 'PROCESSED', processed_at = now(), outcome_code = 'REFUND',
             related_refund_id = ${refund.id}::uuid, locked_until = NULL, lease_token = NULL,
             last_error = NULL, updated_at = now()
       WHERE id = ${event.id}::uuid`;
    return 'PROCESSED';
  }

  /** Our own metadata first, then the provider's references: always inside the same config. */
  private async findAttempt(
    tx: TransactionClient,
    configId: string,
    match: { attemptId?: string; providerSessionRef?: string; providerPaymentRef?: string },
  ): Promise<string | null> {
    const scope = { providerConfigId: configId };
    if (match.attemptId && UUID.test(match.attemptId)) {
      const a = await tx.paymentAttempt.findFirst({
        where: { id: match.attemptId, ...scope },
        select: { id: true },
      });
      if (a) return a.id;
    }
    if (match.providerSessionRef) {
      const a = await tx.paymentAttempt.findFirst({
        where: { providerSessionRef: match.providerSessionRef, ...scope },
        select: { id: true },
      });
      if (a) return a.id;
    }
    if (match.providerPaymentRef) {
      const a = await tx.paymentAttempt.findFirst({
        where: { providerPaymentRef: match.providerPaymentRef, ...scope },
        select: { id: true },
      });
      if (a) return a.id;
    }
    return null;
  }

  private async finish(
    tx: TransactionClient,
    id: string,
    status: 'PROCESSED' | 'IGNORED',
    outcome: string,
    attemptId: string | null = null,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE payment_webhook_events
         SET status = ${status}, processed_at = now(), outcome_code = ${outcome},
             related_attempt_id = ${attemptId}::uuid, locked_until = NULL, lease_token = NULL,
             last_error = NULL, updated_at = now()
       WHERE id = ${id}::uuid`;
  }

  /** DEFERRED while the attempt is unknown, FAILED on a processing error; DEAD at the limit. */
  private async retryOrDie(
    tx: TransactionClient,
    event: ClaimedEvent,
    reason: string,
  ): Promise<WebhookOutcome> {
    const settings = await this.policies.require('payments.webhooks', {}, tx);
    const attempts = event.attempts + 1;
    if (attempts >= settings.maxAttempts) {
      await this.kill(tx, event, reason, attempts);
      return 'DEAD';
    }
    const delay = webhookBackoffSeconds(
      attempts,
      settings.retryBaseSeconds,
      settings.retryMaxSeconds,
    );
    const status = reason === 'UNMATCHED_ATTEMPT' ? 'DEFERRED' : 'FAILED';
    await tx.$executeRaw`
      UPDATE payment_webhook_events
         SET status = ${status}, attempts = ${attempts}, last_error = ${reason},
             next_attempt_at = now() + make_interval(secs => ${delay}::double precision),
             locked_until = NULL, lease_token = NULL, updated_at = now()
       WHERE id = ${event.id}::uuid`;
    return status;
  }

  /** DEAD plus an escalated WEBHOOK_UNMATCHED case: a person decides what the event meant. */
  private async kill(
    tx: TransactionClient,
    event: ClaimedEvent,
    reason: string,
    attempts: number = event.attempts,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE payment_webhook_events
         SET status = 'DEAD', attempts = ${attempts}, last_error = ${reason},
             locked_until = NULL, lease_token = NULL, updated_at = now()
       WHERE id = ${event.id}::uuid`;
    await tx.$executeRaw`
      INSERT INTO payment_reconciliation_cases
        (id, kind, subject_type, subject_id, payment_id, provider_config_id, status,
         escalated_at, evidence, updated_at)
      VALUES (uuidv7(), 'WEBHOOK_UNMATCHED', 'WEBHOOK_EVENT', ${event.id}::uuid, NULL,
              ${event.provider_config_id}::uuid, 'ESCALATED', now(),
              ${JSON.stringify([
                {
                  type: 'WEBHOOK_UNMATCHED',
                  ref: event.provider_event_id,
                  reason,
                  eventType: event.event_type,
                  at: new Date().toISOString(),
                },
              ])}::jsonb, now())
      ON CONFLICT (kind, subject_type, subject_id) WHERE status <> 'RESOLVED' DO NOTHING`;
  }

  /**
   * §5.3: events that were stored but never picked up, or whose retry is due. A fresh outbox
   * message is appended for each; `updated_at` records the re-queue so a slow worker is not
   * flooded with copies. Returns how many were re-queued.
   */
  async sweep(limit = 200): Promise<number> {
    const settings = await this.policies.require('payments.webhooks', {});
    return this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM payment_webhook_events
         WHERE (status = 'RECEIVED'
                AND updated_at < now() - make_interval(secs => ${settings.unqueuedAfterSeconds}::double precision))
            OR (status IN ('DEFERRED', 'FAILED') AND next_attempt_at <= now()
                AND (updated_at <= next_attempt_at
                     OR updated_at < now() - make_interval(secs => ${settings.unqueuedAfterSeconds}::double precision)))
         ORDER BY updated_at
         LIMIT ${limit}
           FOR UPDATE SKIP LOCKED`;
      for (const { id } of due) {
        await this.outbox.append(tx, {
          eventType: WEBHOOK_RECEIVED_EVENT,
          aggregateType: WEBHOOK_EVENT_AGGREGATE,
          aggregateId: id,
          payload: { webhookEventId: id, requeue: randomUUID() },
        });
        await tx.$executeRaw`
          UPDATE payment_webhook_events SET updated_at = now() WHERE id = ${id}::uuid`;
      }
      return due.length;
    });
  }
}
