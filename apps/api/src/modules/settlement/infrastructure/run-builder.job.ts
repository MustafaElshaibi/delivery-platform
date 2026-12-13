import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleInit,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  type ExternalEventHandler,
  EventHandlerRegistry,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { RunSchedulingService } from '../application/run-scheduling.service.js';
import {
  RUN_REQUESTED_EVENT,
  StatementBuilderService,
} from '../application/statement-builder.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `settlement.run-build`. External, not transactional: the builder commits one transaction per
 * party. Redelivery is harmless because the run is claimed with a lease and a finished run stays.
 */
@Injectable()
export class RunBuildHandler implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'settlement.run-build';
  readonly eventType = RUN_REQUESTED_EVENT;

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly builder: StatementBuilderService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const id = String(event.payload.runId ?? '');
    if (UUID.test(id)) await this.builder.buildRun(id);
  }
}

/** The sweep behind the event: PENDING runs and runs whose builder died. Never overlaps. */
@Injectable()
export class RunBuilderJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly scheduling: RunSchedulingService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RunBuilderJob.name);
  }

  onApplicationBootstrap(): void {
    const tick = () => {
      if (this.running) return;
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    };
    this.timer = setInterval(tick, this.env.ORDER_SWEEP_INTERVAL_SECONDS * 1000);
  }

  async sweep(): Promise<void> {
    try {
      const { resumed, failures } = await this.scheduling.resumeRuns();
      if (resumed > 0) this.logger.info({ resumed }, 'Settlement runs resumed');
      for (const err of failures) {
        this.logger.error({ err }, 'Settlement run build failed');
        captureError(err, 'worker-loop', { loop: 'settlement-run-builder' });
      }
    } catch (err) {
      this.logger.error({ err }, 'Settlement run sweep failed');
      captureError(err, 'worker-loop', { loop: 'settlement-run-builder' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
