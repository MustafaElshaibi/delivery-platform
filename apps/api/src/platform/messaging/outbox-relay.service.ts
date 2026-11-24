import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { writeFile } from 'node:fs/promises';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { INTEGRATION_EVENT_PUBLISHER, type IntegrationEventPublisher } from './publisher.js';
import type { IntegrationEventJob } from './outbox.types.js';

/** Lease duration for claimed rows; a crashed relay's rows become claimable again after it. */
export const OUTBOX_LEASE_SECONDS = 30;
/** After this many failed publish attempts a row is parked as FAILED for manual review. */
export const OUTBOX_MAX_ATTEMPTS = 10;
const MAX_BACKOFF_MS = 5 * 60_000;

interface ClaimedRow {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  attempts: number;
  createdAt: Date;
}

export function outboxBackoffMs(attempts: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

/**
 * Worker-side relay: claims pending outbox rows with `FOR UPDATE SKIP LOCKED` (safe with many
 * worker instances), publishes them to BullMQ with `jobId = outbox id` (de-duplicated), then
 * marks them DISPATCHED. Delivery is at-least-once; consumers are idempotent (ADR-0005).
 */
@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, OnApplicationShutdown {
  private running = false;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;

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

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
    this.logger.info('Outbox relay stopped');
  }

  /** Processes one batch. Returns the number of rows claimed. Public for tests/operations. */
  async relayOnce(): Promise<number> {
    const rows = await this.claimBatch(this.env.OUTBOX_BATCH_SIZE);
    if (rows.length === 0) {
      return 0;
    }

    const dispatched: string[] = [];
    for (const row of rows) {
      const job: IntegrationEventJob = {
        messageId: row.id,
        eventType: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        payload: row.payload,
        headers: row.headers,
        occurredAt: row.createdAt.toISOString(),
      };
      try {
        await this.publisher.publish(job);
        dispatched.push(row.id);
      } catch (error) {
        await this.recordFailure(row, error);
      }
    }

    if (dispatched.length > 0) {
      await this.prisma.outboxMessage.updateMany({
        where: { id: { in: dispatched } },
        data: {
          status: 'DISPATCHED',
          dispatchedAt: new Date(),
          lockedUntil: null,
          lastError: null,
        },
      });
    }
    return rows.length;
  }

  private async claimBatch(limit: number): Promise<ClaimedRow[]> {
    return this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE outbox_messages
         SET attempts = attempts + 1,
             locked_until = now() + make_interval(secs => ${OUTBOX_LEASE_SECONDS})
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
                event_type     AS "eventType",
                aggregate_type AS "aggregateType",
                aggregate_id   AS "aggregateId",
                payload,
                headers,
                attempts,
                created_at     AS "createdAt"`;
  }

  private async recordFailure(row: ClaimedRow, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const exhausted = row.attempts >= OUTBOX_MAX_ATTEMPTS;
    const backoffMs = outboxBackoffMs(row.attempts);
    // All outbox timing uses the DATABASE clock (as the claim query does), so relays on hosts
    // with skewed clocks never retry too early or too late.
    await this.prisma.$executeRaw`
      UPDATE outbox_messages
         SET status = ${exhausted ? 'FAILED' : 'PENDING'}::"OutboxStatus",
             locked_until = NULL,
             last_error = ${message.slice(0, 1000)},
             available_at = now() + make_interval(secs => ${backoffMs / 1000})
       WHERE id = ${row.id}::uuid`;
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

  private async runLoop(): Promise<void> {
    while (this.running) {
      let claimed = 0;
      try {
        claimed = await this.relayOnce();
      } catch (error) {
        this.logger.error({ err: error }, 'Outbox relay iteration failed');
      }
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
