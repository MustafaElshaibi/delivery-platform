import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { CashReconciliationService } from '../application/cash-reconciliation.service.js';

/**
 * Daily courier cash reconciliation (T-SETTLEMENT-003), in the worker. Runs every
 * CASH_RECONCILIATION_INTERVAL_MINUTES (60), first one interval after start-up (so a starting
 * worker is not busy with it while it catches up on messages); each run closes the previous
 * local day of every courier with cash, and the unique key writes each day once, so the interval
 * only decides how soon after local midnight the record appears. Never overlapping.
 */
@Injectable()
export class CashReconciliationSweeper
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly reconciliation: CashReconciliationService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CashReconciliationSweeper.name);
  }

  onApplicationBootstrap(): void {
    const tick = () => {
      if (this.running) return;
      this.running = this.run().finally(() => {
        this.running = undefined;
      });
    };
    this.timer = setInterval(tick, this.env.CASH_RECONCILIATION_INTERVAL_MINUTES * 60_000);
  }

  async run(): Promise<void> {
    try {
      const result = await this.reconciliation.runDaily();
      if (result.written > 0) this.logger.info(result, 'Daily cash reconciliation');
    } catch (err) {
      this.logger.error({ err }, 'Daily cash reconciliation failed');
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
