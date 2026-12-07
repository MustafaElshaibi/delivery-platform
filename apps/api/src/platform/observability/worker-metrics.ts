import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { type BatchObservableCallback, metrics, type Observable } from '@opentelemetry/api';
import { Queue } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { redisOptionsFromUrl } from '../redis/redis-options.js';

/** Names of the BullMQ queues to measure; provided by the worker's root module. */
export const METRIC_QUEUE_NAMES = Symbol('METRIC_QUEUE_NAMES');

const JOB_STATES = ['waiting', 'prioritized', 'active', 'delayed', 'failed'] as const;

export interface OutboxStats {
  state: 'pending' | 'unconfirmed' | 'parked';
  count: number;
  oldestAge: number;
}

/**
 * Queue and outbox gauges (plan §23.1), read when metrics are collected. Worker only, so several
 * API instances do not report the same totals. Registers nothing when telemetry is off.
 */
@Injectable()
export class WorkerMetrics implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private queues: Queue[] = [];
  private stop: (() => void) | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(METRIC_QUEUE_NAMES) private readonly queueNames: string[],
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WorkerMetrics.name);
  }

  onApplicationBootstrap(): void {
    if (!this.env.OTEL_ENABLED) return;
    this.queues = this.queueNames.map(
      (name) => new Queue(name, { connection: redisOptionsFromUrl(this.env.REDIS_URL) }),
    );
    const meter = metrics.getMeter('delivery-platform');
    const depth = meter.createObservableGauge('messaging.queue.depth');
    const queueAge = meter.createObservableGauge('messaging.queue.oldest_waiting_age', {
      unit: 's',
    });
    const outbox = meter.createObservableGauge('outbox.messages');
    const outboxAge = meter.createObservableGauge('outbox.oldest_age', { unit: 's' });
    const observables: Observable[] = [depth, queueAge, outbox, outboxAge];

    const callback: BatchObservableCallback = async (result) => {
      try {
        for (const queue of this.queues) {
          const counts = await queue.getJobCounts(...JOB_STATES);
          for (const state of JOB_STATES) {
            result.observe(depth, counts[state] ?? 0, { queue: queue.name, state });
          }
          const [oldest] = await queue.getJobs(['waiting'], 0, 0, true);
          const age = oldest ? (Date.now() - oldest.timestamp - (oldest.delay ?? 0)) / 1000 : 0;
          result.observe(queueAge, Math.max(0, age), { queue: queue.name });
        }
        for (const row of await this.outboxStats()) {
          result.observe(outbox, row.count, { state: row.state });
          result.observe(outboxAge, row.oldestAge, { state: row.state });
        }
      } catch (err) {
        this.logger.warn({ err }, 'Could not collect queue metrics');
      }
    };
    meter.addBatchObservableCallback(callback, observables);
    this.stop = () => meter.removeBatchObservableCallback(callback, observables);
  }

  /** `pending` waits for the relay, `unconfirmed` for a consumer, `parked` for an operator. */
  async outboxStats(): Promise<OutboxStats[]> {
    return this.prisma.$queryRaw<OutboxStats[]>`
      SELECT s.state,
             count(o.id)::int AS count,
             COALESCE(EXTRACT(EPOCH FROM now() - min(o.created_at)), 0)::float8 AS "oldestAge"
        FROM (VALUES ('pending'), ('unconfirmed'), ('parked')) AS s(state)
        LEFT JOIN outbox_messages o
          ON (s.state = 'pending' AND o.status = 'PENDING')
          OR (s.state = 'unconfirmed' AND o.status = 'DISPATCHED' AND o.processed_at IS NULL)
          OR (s.state = 'parked' AND o.status = 'FAILED')
       GROUP BY s.state`;
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stop?.();
    await Promise.all(this.queues.map((queue) => queue.close()));
  }
}
