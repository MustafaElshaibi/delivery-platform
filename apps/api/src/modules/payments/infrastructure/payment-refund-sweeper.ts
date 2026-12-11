import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { RefundBackfillService } from '../application/refund-backfill.service.js';

/** Worker sweep: the S1→S4 backfill, stale REQUESTED refunds and proposal expiry. Never overlaps. */
@Injectable()
export class PaymentRefundSweeper implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly backfill: RefundBackfillService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PaymentRefundSweeper.name);
  }

  onApplicationBootstrap(): void {
    const tick = () => {
      if (this.running) return;
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    };
    tick(); // the one-off conversion runs at start-up too
    this.timer = setInterval(tick, this.env.ORDER_SWEEP_INTERVAL_SECONDS * 1000);
  }

  async sweep(): Promise<void> {
    try {
      const done = await this.backfill.run();
      if (done.unapplied + done.closed + done.requeued + done.expired > 0) {
        this.logger.info(done, 'Refund sweep converted pending work');
      }
    } catch (err) {
      this.logger.error({ err }, 'Refund sweep failed');
      captureError(err, 'worker-loop', { loop: 'payment-refund-sweep' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
