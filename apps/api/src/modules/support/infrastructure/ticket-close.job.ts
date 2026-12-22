import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../../../platform/observability/error-reporting.js';
import { TicketClosing } from '../application/ticket-closing.service.js';

const INTERVAL_MS = 3_600_000;

/** Worker, hourly: closes resolved tickets whose reopen window passed. Never overlapping. */
@Injectable()
export class TicketCloseJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly closing: TicketClosing,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(TicketCloseJob.name);
  }

  onApplicationBootstrap(): void {
    const tick = () => {
      if (this.running) return;
      this.running = this.run().finally(() => {
        this.running = undefined;
      });
    };
    this.timer = setInterval(tick, INTERVAL_MS);
  }

  async run(): Promise<void> {
    try {
      const closed = await this.closing.closeExpired();
      if (closed > 0) this.logger.info({ closed }, 'Resolved support tickets closed');
    } catch (err) {
      this.logger.error({ err }, 'Closing resolved support tickets failed');
      captureError(err, 'worker-loop', { loop: 'support-ticket-close' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
