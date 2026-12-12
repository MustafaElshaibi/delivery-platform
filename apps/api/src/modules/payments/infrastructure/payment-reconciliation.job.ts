import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { ReconciliationService } from '../application/reconciliation.service.js';

/**
 * `PaymentReconciliationJob` (ADR-0036 §7.2): the external job that opens cases for stuck work and
 * checks due ones with a lease. Cadence `payments.reconciliation.sweepSeconds`; never overlaps.
 */
@Injectable()
export class PaymentReconciliationJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly policies: PolicyResolver,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PaymentReconciliationJob.name);
  }

  onApplicationBootstrap(): void {
    this.schedule(20);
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
    let next = 30;
    try {
      next = (await this.policies.require('payments.reconciliation', {})).sweepSeconds;
      const opened = await this.reconciliation.openStuckCases();
      const checked = await this.reconciliation.runDue();
      if (opened + checked > 0) {
        this.logger.info({ opened, checked }, 'Reconciled unconfirmed payment outcomes');
      }
    } catch (err) {
      this.logger.error({ err }, 'Payment reconciliation failed');
      captureError(err, 'worker-loop', { loop: 'payment-reconciliation' });
    }
    this.schedule(next);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
