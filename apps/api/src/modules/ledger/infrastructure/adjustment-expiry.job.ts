import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { AdjustmentService } from '../application/adjustment.service.js';

const INTERVAL_MS = 3_600_000;
const BATCH = 100;

/** `AdjustmentProposalExpiry` (worker, hourly): one transaction per proposal, never overlapping. */
@Injectable()
export class AdjustmentExpiryJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly adjustments: AdjustmentService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AdjustmentExpiryJob.name);
  }

  onApplicationBootstrap(): void {
    const tick = () => {
      if (this.running) return;
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    };
    this.timer = setInterval(tick, INTERVAL_MS);
  }

  /** Returns how many proposals expired. A failure does not stop the others. */
  async sweep(): Promise<number> {
    let expired = 0;
    try {
      for (const id of await this.adjustments.expiredProposals(BATCH)) {
        try {
          if (await this.adjustments.expire(id)) expired += 1;
        } catch (err) {
          this.logger.error({ err, adjustmentId: id }, 'Adjustment expiry failed');
          captureError(err, 'worker-loop', { loop: 'adjustment-expiry' });
        }
      }
      if (expired > 0) this.logger.info({ expired }, 'Adjustment proposals expired');
    } catch (err) {
      this.logger.error({ err }, 'Adjustment expiry sweep failed');
      captureError(err, 'worker-loop', { loop: 'adjustment-expiry' });
    }
    return expired;
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
