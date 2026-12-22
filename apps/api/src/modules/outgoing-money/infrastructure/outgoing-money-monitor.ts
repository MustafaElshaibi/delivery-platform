import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { metrics, type ObservableResult } from '@opentelemetry/api';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { OutgoingMoneyGate } from '../application/outgoing-money-gate.service.js';
import { HOLD_CAUSES, type HoldCause } from '../domain/gate.js';

/** Worker: the gauge `payments.outgoing.held` per cause, and one log line when the state changes. */
@Injectable()
export class OutgoingMoneyMonitor implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private last: string | undefined;
  private causes: HoldCause[] = [];
  private stopMetric: (() => void) | undefined;

  constructor(
    private readonly gate: OutgoingMoneyGate,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutgoingMoneyMonitor.name);
  }

  onApplicationBootstrap(): void {
    if (this.env.OTEL_ENABLED) {
      const gauge = metrics
        .getMeter('delivery-platform')
        .createObservableGauge('payments.outgoing.held');
      const observe = (result: ObservableResult) => {
        for (const cause of HOLD_CAUSES) {
          result.observe(this.causes.includes(cause) ? 1 : 0, { cause });
        }
      };
      gauge.addCallback(observe);
      this.stopMetric = () => gauge.removeCallback(observe);
    }
    const tick = () => {
      if (this.running) return;
      this.running = this.check().finally(() => {
        this.running = undefined;
      });
    };
    tick();
    this.timer = setInterval(tick, this.env.ORDER_SWEEP_INTERVAL_SECONDS * 1000);
  }

  async check(): Promise<void> {
    const { causes } = await this.gate.peek();
    this.causes = causes;
    const state = causes.join(',');
    if (state === this.last) return;
    const first = this.last === undefined;
    this.last = state;
    if (state) this.logger.warn({ causes }, 'Outgoing provider money is held');
    else if (!first) this.logger.info('Outgoing provider money is open again');
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    this.stopMetric?.();
    await this.running;
  }
}
