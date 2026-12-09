import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { SpanKind } from '@opentelemetry/api';
import { PinoLogger } from 'nestjs-pino';
import { writeFile } from 'node:fs/promises';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { captureError } from '../observability/error-reporting.js';
import { traceCarrier, withSpan } from '../observability/tracing.js';
import { INTEGRATION_EVENT_PUBLISHER, type IntegrationEventPublisher } from './publisher.js';
import type { IntegrationEventJob } from './outbox.types.js';

/** Lease duration for claimed rows; a crashed relay's rows become claimable again after it. */
export const OUTBOX_LEASE_SECONDS = 30;
/** Default maximum failed publish attempts before parking; configurable per deployment. */
export const OUTBOX_MAX_ATTEMPTS = 10;
/** A dispatched row with no consumer confirmation after this long is considered lost. */
export const OUTBOX_UNCONFIRMED_AFTER_SECONDS = 15 * 60;
/** Lost-job re-dispatches before the row is parked as FAILED for review. */
export const OUTBOX_MAX_REDISPATCHES = 3;
/** Confirmed rows are deleted after this many days (processed_messages keep 30 days). */
export const OUTBOX_RETENTION_DAYS = 7;
const MAX_BACKOFF_MS = 5 * 60_000;
const MAINTENANCE_INTERVAL_MS = 60_000;

interface ClaimedRow {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: bigint | null;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  attempts: number;
  leaseToken: string;
  createdAt: Date;
}

export function outboxBackoffMs(attempts: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

/**
 * Worker-side relay (ADR-0005, revised session 2). Guarantees: AT-LEAST-ONCE delivery.
 * - Claims pending rows with `FOR UPDATE SKIP LOCKED` and a lease + fencing token, so a relay
 *   whose lease expired cannot overwrite the outcome recorded by the new lease holder.
 * - Publishes with `jobId = outbox id` (BullMQ de-duplicates while the job is retained).
 * - The consumer confirms with `processed_at`; rows dispatched but never confirmed (job lost,
 *   e.g. Redis data loss) are re-dispatched by {@link sweepUnconfirmed}, then parked as FAILED.
 * - All timing uses the database clock.
 */
@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private running = false;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;
  private lastMaintenance = 0;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(INTEGRATION_EVENT_PUBLISHER) private readonly publisher: IntegrationEventPublisher,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutboxRelayService.name);
  }

  onApplicationBootstrap(): void {
    this.running = true;
    this.loop = this.runLoop();
    this.logger.info('Outbox relay started');
  }

  /**
   * Stops BEFORE connections close (Nest order: onModuleDestroy → beforeApplicationShutdown →
   * onApplicationShutdown; PrismaService/RedisService close in onApplicationShutdown).
   */
  async beforeApplicationShutdown(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
    this.logger.info('Outbox relay stopped');
  }

  /** Processes one batch. Returns the number of rows claimed. Public for tests/operations. */
  async relayOnce(): Promise<number> {
    const rows = await this.claimBatch(this.env.OUTBOX_BATCH_SIZE);
    for (const row of rows) {
      const job: IntegrationEventJob = {
        messageId: row.id,
        eventType: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        aggregateVersion: row.aggregateVersion === null ? null : row.aggregateVersion.toString(),
        payload: row.payload,
        headers: row.headers,
        occurredAt: row.createdAt.toISOString(),
      };
      // One span per event, continuing the trace of the request that wrote it.
      await withSpan(
        'outbox publish',
        {
          kind: SpanKind.PRODUCER,
          carrier: row.headers,
          attributes: { 'messaging.message.id': row.id, 'app.event_type': row.eventType },
        },
        async () => {
          try {
            // The consumer span becomes a child of this one.
            const headers = { ...job.headers, ...traceCarrier() };
            await this.publisher.publish({ ...job, headers });
            await this.markDispatched(row);
          } catch (error) {
            await this.recordFailure(row, error);
          }
        },
      );
    }
    return rows.length;
  }

  /**
   * Re-dispatches rows whose consumer never confirmed them (lost BullMQ job), and parks rows
   * that exceeded {@link OUTBOX_MAX_REDISPATCHES}. Re-publishing is safe: jobId de-duplicates a
   * job that still exists, and consumers are idempotent. Returns rows reset to PENDING.
   */
  async sweepUnconfirmed(): Promise<number> {
    const parked = await this.prisma.$executeRaw`
      UPDATE outbox_messages
         SET status = 'FAILED'::"OutboxStatus",
             last_error = 'Not confirmed by consumer after maximum re-dispatches'
       WHERE status = 'DISPATCHED'
         AND processed_at IS NULL
         AND dispatched_at < now() - make_interval(secs => ${OUTBOX_UNCONFIRMED_AFTER_SECONDS})
         AND redispatch_count >= ${OUTBOX_MAX_REDISPATCHES}`;
    if (parked > 0) {
      this.logger.error({ parked }, 'Outbox rows parked: consumer never confirmed processing');
    }
    return this.prisma.$executeRaw`
      UPDATE outbox_messages
         SET status = 'PENDING'::"OutboxStatus",
             redispatch_count = redispatch_count + 1,
             available_at = now(),
             locked_until = NULL,
             lease_token = NULL
       WHERE status = 'DISPATCHED'
         AND processed_at IS NULL
         AND dispatched_at < now() - make_interval(secs => ${OUTBOX_UNCONFIRMED_AFTER_SECONDS})
         AND redispatch_count < ${OUTBOX_MAX_REDISPATCHES}`;
  }

  /** Deletes confirmed rows older than the retention period, in bounded batches. */
  async purgeConfirmed(batchSize = 1000): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM outbox_messages
       WHERE id IN (
             SELECT id FROM outbox_messages
              WHERE status = 'DISPATCHED'
                AND processed_at < now() - make_interval(days => ${OUTBOX_RETENTION_DAYS})
              LIMIT ${batchSize})`;
  }

  /**
   * Retention for other platform records: consumer markers outlive outbox rows (30 > 7 days) so a
   * re-dispatched event is still recognised; idempotency records are removed after expiry.
   */
  async purgePlatformRecords(batchSize = 1000): Promise<number> {
    const markers = await this.prisma.$executeRaw`
      DELETE FROM processed_messages
       WHERE (consumer, message_id) IN (
             SELECT consumer, message_id FROM processed_messages
              WHERE processed_at < now() - interval '30 days' LIMIT ${batchSize})`;
    const idempotency = await this.prisma.$executeRaw`
      DELETE FROM idempotency_records
       WHERE id IN (SELECT id FROM idempotency_records WHERE expires_at < now() LIMIT ${batchSize})`;
    return markers + idempotency;
  }

  private async claimBatch(limit: number): Promise<ClaimedRow[]> {
    return this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE outbox_messages
         SET attempts = attempts + 1,
             locked_until = now() + make_interval(secs => ${OUTBOX_LEASE_SECONDS}),
             lease_token = gen_random_uuid()
       WHERE id IN (
             SELECT id
               FROM outbox_messages
              WHERE status = 'PENDING'
                AND available_at <= now()
                AND (locked_until IS NULL OR locked_until < now())
              ORDER BY created_at, id
              LIMIT ${limit}
                FOR UPDATE SKIP LOCKED)
      RETURNING id,
                event_type        AS "eventType",
                aggregate_type    AS "aggregateType",
                aggregate_id      AS "aggregateId",
                aggregate_version AS "aggregateVersion",
                payload,
                headers,
                attempts,
                lease_token::text AS "leaseToken",
                created_at        AS "createdAt"`;
  }

  /** Fenced: a no-op when another relay took over this row after our lease expired. */
  private async markDispatched(row: ClaimedRow): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE outbox_messages
         SET status = 'DISPATCHED'::"OutboxStatus",
             dispatched_at = now(),
             locked_until = NULL,
             lease_token = NULL,
             last_error = NULL
       WHERE id = ${row.id}::uuid AND lease_token = ${row.leaseToken}::uuid`;
  }

  private async recordFailure(row: ClaimedRow, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const exhausted = row.attempts >= this.env.OUTBOX_MAX_ATTEMPTS;
    const backoffMs = outboxBackoffMs(row.attempts);
    const updated = await this.prisma.$executeRaw`
      UPDATE outbox_messages
         SET status = ${exhausted ? 'FAILED' : 'PENDING'}::"OutboxStatus",
             locked_until = NULL,
             lease_token = NULL,
             last_error = ${message.slice(0, 1000)},
             available_at = now() + make_interval(secs => ${backoffMs / 1000})
       WHERE id = ${row.id}::uuid AND lease_token = ${row.leaseToken}::uuid`;
    if (updated === 0) {
      return; // lease lost to another relay; its outcome stands
    }
    this.logger.warn(
      { outboxId: row.id, eventType: row.eventType, attempts: row.attempts, exhausted },
      'Outbox publish failed',
    );
  }

  /**
   * Liveness signal for container health checks: proves the relay loop is still iterating
   * (a hung loop stops touching the file). Failures here never affect relaying.
   */
  private async touchHeartbeat(): Promise<void> {
    if (!this.env.WORKER_HEARTBEAT_FILE) return;
    try {
      await writeFile(this.env.WORKER_HEARTBEAT_FILE, new Date().toISOString());
    } catch (error) {
      this.logger.warn({ err: error }, 'Could not write worker heartbeat file');
    }
  }

  private async maintenance(): Promise<void> {
    if (Date.now() - this.lastMaintenance < MAINTENANCE_INTERVAL_MS) return;
    this.lastMaintenance = Date.now();
    try {
      const redispatched = await this.sweepUnconfirmed();
      const purged = (await this.purgeConfirmed()) + (await this.purgePlatformRecords());
      if (redispatched > 0) {
        this.logger.warn({ redispatched }, 'Re-dispatched unconfirmed outbox rows');
      }
      if (purged > 0) this.logger.debug({ purged }, 'Purged confirmed outbox rows');
    } catch (error) {
      this.logger.error({ err: error }, 'Outbox maintenance failed');
      captureError(error, 'worker-loop', { loop: 'outbox-maintenance' });
    }
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      let claimed = 0;
      try {
        claimed = await this.relayOnce();
      } catch (error) {
        this.logger.error({ err: error }, 'Outbox relay iteration failed');
        captureError(error, 'worker-loop', { loop: 'outbox-relay' });
      }
      await this.maintenance();
      await this.touchHeartbeat();
      if (claimed < this.env.OUTBOX_BATCH_SIZE && this.running) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.env.OUTBOX_POLL_INTERVAL_MS);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    }
  }
}
