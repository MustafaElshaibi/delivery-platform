import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { RunSchedulingService } from '../application/run-scheduling.service.js';

const INTERVAL_MS = 60_000;

/** `SettlementScheduler` (worker): every minute, creates the runs that are due. Never overlaps. */
@Injectable()
export class SettlementScheduler implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly scheduling: RunSchedulingService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SettlementScheduler.name);
  }

  onApplicationBootstrap(): void {
    const tick = () => {
      if (this.running) return;
      this.running = this.tick().finally(() => {
        this.running = undefined;
      });
    };
    this.timer = setInterval(tick, INTERVAL_MS);
  }

  async tick(now = new Date()): Promise<void> {
    try {
      const { created, failures } = await this.scheduling.scheduleDueRuns(now);
      if (created.length > 0) this.logger.info({ runIds: created }, 'Settlement runs scheduled');
      for (const failure of failures) {
        this.logger.error(
          { err: failure.error, marketId: failure.marketId, stream: failure.stream },
          'Settlement scheduling failed for a market',
        );
        captureError(failure.error, 'worker-loop', { loop: 'settlement-scheduler' });
      }
    } catch (err) {
      this.logger.error({ err }, 'Settlement scheduler failed');
      captureError(err, 'worker-loop', { loop: 'settlement-scheduler' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
