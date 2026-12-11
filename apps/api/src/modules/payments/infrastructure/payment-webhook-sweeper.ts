import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { WebhookApplyService } from '../application/webhook-apply.service.js';

/** Re-queues stored events that were never processed (§5.3). Never overlaps itself. */
@Injectable()
export class PaymentWebhookSweeper implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly apply: WebhookApplyService,
    private readonly policies: PolicyResolver,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PaymentWebhookSweeper.name);
  }

  onApplicationBootstrap(): void {
    this.schedule(15);
  }

  private schedule(seconds: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick().finally(() => {
        this.running = undefined;
      });
    }, seconds * 1000);
  }

  private async tick(): Promise<void> {
    let next = 60;
    try {
      next = (await this.policies.require('payments.webhooks', {})).sweepSeconds;
      const queued = await this.apply.sweep();
      if (queued > 0) this.logger.info({ queued }, 'Re-queued unprocessed payment webhooks');
    } catch (err) {
      this.logger.error({ err }, 'Payment webhook sweep failed');
      captureError(err, 'worker-loop', { loop: 'payment-webhook-sweep' });
    }
    this.schedule(next);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
