import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { type Job, Worker } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { redisOptionsFromUrl } from '../redis/redis-options.js';
import { EventHandlerRegistry } from './event-handler.registry.js';
import { INTEGRATION_EVENTS_QUEUE, type IntegrationEventJob } from './outbox.types.js';
import { ProcessedMessages } from './processed-messages.js';

/** Dispatches one integration event to every registered handler, each at most once. */
export async function dispatchIntegrationEvent(
  event: IntegrationEventJob,
  registry: EventHandlerRegistry,
  processed: ProcessedMessages,
): Promise<number> {
  let ran = 0;
  for (const handler of registry.handlersFor(event.eventType)) {
    const didRun = await processed.runOnce(handler.consumer, event.messageId, (tx) =>
      handler.handle(event, tx),
    );
    if (didRun) ran += 1;
  }
  return ran;
}

/** BullMQ worker for the integration-events queue (worker process only). */
@Injectable()
export class IntegrationEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private worker: Worker<IntegrationEventJob> | undefined;

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly registry: EventHandlerRegistry,
    private readonly processed: ProcessedMessages,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(IntegrationEventsConsumer.name);
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker<IntegrationEventJob>(
      INTEGRATION_EVENTS_QUEUE,
      async (job: Job<IntegrationEventJob>) => {
        const ran = await dispatchIntegrationEvent(job.data, this.registry, this.processed);
        if (ran === 0) {
          this.logger.debug({ eventType: job.data.eventType, jobId: job.id }, 'No handler ran');
        }
      },
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 10,
      },
    );
    this.worker.on('failed', (job, err) => {
      this.logger.warn(
        { jobId: job?.id, eventType: job?.data.eventType, attemptsMade: job?.attemptsMade, err },
        'Integration event handler failed',
      );
    });
    this.logger.info('Integration events consumer started');
  }

  async onApplicationShutdown(): Promise<void> {
    // close() waits for in-flight jobs to finish (graceful shutdown, plan §22.5).
    await this.worker?.close();
  }
}
