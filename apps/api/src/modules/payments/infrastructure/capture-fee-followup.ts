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
  EventHandlerRegistry,
  type ExternalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { CaptureFeeFollowUpService } from '../application/capture-fee-followup.service.js';
import { CAPTURE_FEE_FOLLOWUP_EVENT } from '../domain/capture-fee.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `payments.capture-fee-followup`: external (the provider read). Idempotent through the claim. */
@Injectable()
export class CaptureFeeFollowUpHandler implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'payments.capture-fee-followup';
  readonly eventType = CAPTURE_FEE_FOLLOWUP_EVENT;

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly followUp: CaptureFeeFollowUpService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const id = String(event.payload.attemptId ?? '');
    if (UUID.test(id)) await this.followUp.run(id);
  }
}

/** Worker sweep of the fee reads that are due (backoff, a lost event, older captures). */
@Injectable()
export class CaptureFeeSweeper implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly followUp: CaptureFeeFollowUpService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CaptureFeeSweeper.name);
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      if (this.running) return; // never overlap sweeps
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    }, this.env.ORDER_SWEEP_INTERVAL_SECONDS * 1000);
  }

  async sweep(): Promise<void> {
    try {
      const handled = await this.followUp.sweep();
      if (handled > 0) this.logger.info({ handled }, 'Followed up capture fees');
    } catch (err) {
      this.logger.error({ err }, 'Capture fee sweep failed');
      captureError(err, 'worker-loop', { loop: 'payment-capture-fee-sweep' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
