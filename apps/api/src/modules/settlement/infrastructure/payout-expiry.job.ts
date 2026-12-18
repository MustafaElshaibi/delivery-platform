import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { PayoutService } from '../application/payout.service.js';

const INTERVAL_MS = 3_600_000;
const BATCH = 100;

/** `PayoutProposalExpiry` (worker, hourly): one transaction per proposal, never overlapping. */
@Injectable()
export class PayoutExpiryJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly payouts: PayoutService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PayoutExpiryJob.name);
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
  async sweep(marketId?: string): Promise<number> {
    let expired = 0;
    try {
      for (const id of await this.payouts.expiredProposals(BATCH, marketId)) {
        try {
          if (await this.payouts.expire(id)) expired += 1;
        } catch (err) {
          this.logger.error({ err, payoutId: id }, 'Payout expiry failed');
          captureError(err, 'worker-loop', { loop: 'payout-expiry' });
        }
      }
      if (expired > 0) this.logger.info({ expired }, 'Payout proposals expired');
    } catch (err) {
      this.logger.error({ err }, 'Payout expiry sweep failed');
      captureError(err, 'worker-loop', { loop: 'payout-expiry' });
    }
    return expired;
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
