import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { type Job, Queue, Worker } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  EventHandlerRegistry,
  type ExternalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { withJobSpan } from '../../../platform/observability/tracing.js';
import { redisOptionsFromUrl } from '../../../platform/redis/redis-options.js';
import { DispatchService } from '../application/dispatch.service.js';

export const DISPATCH_QUEUE = 'delivery-dispatch';

type DispatchJob = { kind: 'start'; deliveryId: string } | { kind: 'expire'; offerId: string };

const delayUntil = (iso: unknown) => {
  const at = Date.parse(String(iso ?? ''));
  // A small margin so the database clock has certainly passed the time.
  return Number.isNaN(at) ? 0 : Math.max(0, at - Date.now()) + 1000;
};

function dispatchQueue(env: AppEnv): Queue<DispatchJob> {
  return new Queue<DispatchJob>(DISPATCH_QUEUE, {
    connection: redisOptionsFromUrl(env.REDIS_URL),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
}

/**
 * D-008 timeliness: `delivery.created` schedules the start of the search at dispatch_at, and
 * `delivery.offered` schedules the offer's expiry. PostgreSQL times decide; a lost job only
 * delays things until the sweep. Job ids are per delivery/offer (BullMQ forbids ':').
 */
@Injectable()
export class DispatchScheduler implements OnModuleInit, OnApplicationShutdown {
  readonly queue: Queue<DispatchJob>;

  constructor(
    private readonly registry: EventHandlerRegistry,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.queue = dispatchQueue(env);
  }

  onModuleInit(): void {
    const created: ExternalEventHandler = {
      kind: 'external',
      consumer: 'delivery.schedule-dispatch',
      eventType: 'delivery.created',
      handle: async (event: IntegrationEventJob) => {
        const deliveryId = String(event.payload.deliveryId);
        await this.queue.add(
          'start',
          { kind: 'start', deliveryId },
          { jobId: `dispatch-${deliveryId}`, delay: delayUntil(event.payload.dispatchAt) },
        );
      },
    };
    const offered: ExternalEventHandler = {
      kind: 'external',
      consumer: 'delivery.schedule-offer-expiry',
      eventType: 'delivery.offered',
      handle: async (event: IntegrationEventJob) => {
        const offerId = String(event.payload.offerId);
        await this.queue.add(
          'expire',
          { kind: 'expire', offerId },
          { jobId: `offer-${offerId}`, delay: delayUntil(event.payload.expiresAt) },
        );
      },
    };
    // The branch marked the order ready early: start now (a separate job id, because the
    // delayed start job of the same delivery may still be waiting).
    const due: ExternalEventHandler = {
      kind: 'external',
      consumer: 'delivery.dispatch-now',
      eventType: 'delivery.dispatch_due',
      handle: async (event: IntegrationEventJob) => {
        const deliveryId = String(event.payload.deliveryId);
        await this.queue.add(
          'start',
          { kind: 'start', deliveryId },
          { jobId: `dispatch-now-${deliveryId}` },
        );
      },
    };
    this.registry.register(created);
    this.registry.register(offered);
    this.registry.register(due);
  }

  /** After the consumers stopped: a job still in hand may add to this queue. */
  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}

/** Runs the dispatch jobs (start searching, expire an offer). */
@Injectable()
export class DispatchConsumer implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private worker: Worker<DispatchJob> | undefined;

  constructor(
    private readonly dispatch: DispatchService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DispatchConsumer.name);
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker<DispatchJob>(
      DISPATCH_QUEUE,
      (job: Job<DispatchJob>) =>
        withJobSpan(DISPATCH_QUEUE, job, async () => {
          if (job.data.kind === 'start') await this.dispatch.startDue(job.data.deliveryId);
          else await this.dispatch.expireOffer(job.data.offerId);
        }),
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 5,
      },
    );
    this.worker.on('failed', (job, err) =>
      this.logger.warn({ jobId: job?.id, err }, 'Dispatch job failed'),
    );
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}

/** Database recovery sweep for dispatch (~30 s), never overlapping. */
@Injectable()
export class DispatchSweeper implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly dispatch: DispatchService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DispatchSweeper.name);
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    }, this.env.DISPATCH_SWEEP_INTERVAL_SECONDS * 1000);
  }

  async sweep(): Promise<void> {
    try {
      const result = await this.dispatch.sweep();
      if (result.started + result.expired + result.offered > 0) {
        this.logger.info(result, 'Dispatch sweep');
      }
    } catch (err) {
      this.logger.error({ err }, 'Dispatch sweep failed');
      captureError(err, 'worker-loop', { loop: 'dispatch-sweep' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
