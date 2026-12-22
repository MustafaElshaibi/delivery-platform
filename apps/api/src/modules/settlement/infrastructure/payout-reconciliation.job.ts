import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { PayoutProviderService } from '../application/payout-provider.service.js';
import { PayoutReconciliationService } from '../application/payout-reconciliation.service.js';

/** The pause between sweeps when no policy can be read (per-market cadence is the policy's). */
const FALLBACK_SECONDS = 30;

/**
 * `PayoutReconciliationJob` (settlement-lifecycle §5.3, §7.4): opens cases for payouts left in
 * UNKNOWN or too long in PROCESSING and checks due ones with a lease. The cadence is
 * `settlement.reconciliation.sweepSeconds` of the platform scope; it never overlaps itself.
 */
@Injectable()
export class PayoutReconciliationJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly reconciliation: PayoutReconciliationService,
    private readonly provider: PayoutProviderService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PayoutReconciliationJob.name);
  }

  onApplicationBootstrap(): void {
    this.schedule(25);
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
    let next = FALLBACK_SECONDS;
    try {
      next = await this.reconciliation.sweepSeconds();
    } catch {
      // No platform-scope policy readable: keep the fallback cadence.
    }
    try {
      const requeued = await this.provider.requeueHeld();
      if (requeued > 0) this.logger.info({ requeued }, 'Queued payouts again after the release');
      const now = new Date();
      const opened = await this.reconciliation.openStuckCases(now);
      const checked = await this.reconciliation.runDue(now);
      if (opened + checked > 0) {
        this.logger.info({ opened, checked }, 'Reconciled unconfirmed payout outcomes');
      }
    } catch (err) {
      this.logger.error({ err }, 'Payout reconciliation failed');
      captureError(err, 'worker-loop', { loop: 'payout-reconciliation' });
    }
    this.schedule(next);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
