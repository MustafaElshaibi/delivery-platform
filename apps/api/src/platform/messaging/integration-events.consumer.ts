import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { type Job, Worker } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { withJobSpan } from '../observability/tracing.js';
import { redisOptionsFromUrl } from '../redis/redis-options.js';
import { EventHandlerRegistry } from './event-handler.registry.js';
import { INTEGRATION_JOB_OPTIONS } from './publisher.js';
import { INTEGRATION_EVENTS_QUEUE, type IntegrationEventJob } from './outbox.types.js';
import { ProcessedMessages } from './processed-messages.js';

/**
 * Runs every registered handler for one event. Transactional handlers are skipped when their
 * marker already exists; external handlers always run and must be idempotent themselves.
 * Throws if any handler throws (BullMQ retries the job; already-committed transactional handlers
 * are skipped on retry). Returns how many handlers did work.
 */
export async function dispatchIntegrationEvent(
  event: IntegrationEventJob,
  registry: EventHandlerRegistry,
  processed: ProcessedMessages,
): Promise<number> {
  let ran = 0;
  for (const handler of registry.handlersFor(event.eventType)) {
    if (handler.kind === 'transactional') {
      const didRun = await processed.runOnce(handler.consumer, event.messageId, (tx) =>
        handler.handle(event, tx),
      );
      if (didRun) ran += 1;
    } else {
      await handler.handle(event);
      ran += 1;
    }
  }
  return ran;
}

/** BullMQ worker for the integration-events queue (worker process only). */
@Injectable()
export class IntegrationEventsConsumer
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private worker: Worker<IntegrationEventJob> | undefined;

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly registry: EventHandlerRegistry,
    private readonly processed: ProcessedMessages,
    private readonly prisma: PrismaService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(IntegrationEventsConsumer.name);
  }

  /** Processes one job: dispatch, then confirm the outbox row (lost-job detection, ADR-0005). */
  async process(event: IntegrationEventJob): Promise<void> {
    const ran = await dispatchIntegrationEvent(event, this.registry, this.processed);
    await this.prisma.outboxMessage.updateMany({
      where: { id: event.messageId, processedAt: null },
      data: { processedAt: new Date() },
    });
    if (ran === 0) {
      this.logger.debug(
        { eventType: event.eventType, messageId: event.messageId },
        'No handler ran',
      );
    }
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker<IntegrationEventJob>(
      INTEGRATION_EVENTS_QUEUE,
      (job: Job<IntegrationEventJob>) =>
        withJobSpan(INTEGRATION_EVENTS_QUEUE, job, () => this.process(job.data)),
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 10,
      },
    );
    this.worker.on('failed', (job, err) => {
      if (job && job.attemptsMade >= (job.opts.attempts ?? INTEGRATION_JOB_OPTIONS.attempts)) {
        void this.prisma.outboxMessage
          .updateMany({
            where: { id: job.data.messageId, status: 'DISPATCHED', processedAt: null },
            data: { status: 'FAILED', lastError: 'Integration event exhausted retries' },
          })
          .catch(() =>
            this.logger.error({ jobId: job.id }, 'Could not park failed integration event'),
          );
      }
      this.logger.warn(
        { jobId: job?.id, eventType: job?.data.eventType, attemptsMade: job?.attemptsMade, err },
        'Integration event handler failed',
      );
    });
    this.logger.info('Integration events consumer started');
  }

  async beforeApplicationShutdown(): Promise<void> {
    // close() waits for in-flight jobs to finish (graceful shutdown, plan §22.5).
    await this.worker?.close();
  }
}
