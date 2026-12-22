import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { type BatchObservableCallback, metrics } from '@opentelemetry/api';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';

export interface UnassignedStats {
  /** `escalated` waits for operations; `searching` is still being offered. */
  state: 'searching' | 'escalated';
  count: number;
  oldestAge: number;
}

/**
 * `delivery.unassigned` and `delivery.unassigned.oldest_age` (state): deliveries looking for a
 * courier. Worker only, like the queue gauges; nothing when telemetry is off.
 */
@Injectable()
export class DeliveryMetrics implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private stop: (() => void) | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DeliveryMetrics.name);
  }

  onApplicationBootstrap(): void {
    if (!this.env.OTEL_ENABLED) return;
    const meter = metrics.getMeter('delivery-platform');
    const count = meter.createObservableGauge('delivery.unassigned');
    const age = meter.createObservableGauge('delivery.unassigned.oldest_age', { unit: 's' });
    const callback: BatchObservableCallback = async (result) => {
      try {
        for (const row of await this.unassigned()) {
          result.observe(count, row.count, { state: row.state });
          result.observe(age, row.oldestAge, { state: row.state });
        }
      } catch (err) {
        this.logger.warn({ err }, 'Could not collect delivery metrics');
      }
    };
    meter.addBatchObservableCallback(callback, [count, age]);
    this.stop = () => meter.removeBatchObservableCallback(callback, [count, age]);
  }

  /** Both states are always returned, with 0 when empty. */
  unassigned(): Promise<UnassignedStats[]> {
    return this.prisma.$queryRaw<UnassignedStats[]>`
      SELECT s.state,
             count(d.id)::int AS count,
             COALESCE(EXTRACT(EPOCH FROM now() - min(d.searching_since)), 0)::float8 AS "oldestAge"
        FROM (VALUES ('searching'), ('escalated')) AS s(state)
        LEFT JOIN deliveries d
          ON d.status = 'SEARCHING'
         AND (d.escalated_at IS NOT NULL) = (s.state = 'escalated')
       GROUP BY s.state`;
  }

  beforeApplicationShutdown(): void {
    this.stop?.();
  }
}
