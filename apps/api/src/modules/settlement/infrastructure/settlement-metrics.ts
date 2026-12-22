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
import { GaugeSeries } from '../../../platform/observability/gauge-series.js';

export interface PayoutCaseStats {
  kind: string;
  count: number;
  oldestAge: number;
}

/**
 * `settlement.payout_cases.open` and `.oldest_age` (kind): payout cases not yet resolved, such as an
 * unknown outcome at the provider. Worker only; nothing when telemetry is off.
 */
@Injectable()
export class SettlementMetrics implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private stop: (() => void) | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SettlementMetrics.name);
  }

  onApplicationBootstrap(): void {
    if (!this.env.OTEL_ENABLED) return;
    const meter = metrics.getMeter('delivery-platform');
    const count = meter.createObservableGauge('settlement.payout_cases.open');
    const age = meter.createObservableGauge('settlement.payout_cases.oldest_age', { unit: 's' });
    const countSeries = new GaugeSeries(count);
    const ageSeries = new GaugeSeries(age);
    const callback: BatchObservableCallback = async (result) => {
      try {
        const rows = await this.openCases();
        countSeries.observe(
          result,
          rows.map((row) => ({ attributes: { kind: row.kind }, value: row.count })),
        );
        ageSeries.observe(
          result,
          rows.map((row) => ({ attributes: { kind: row.kind }, value: row.oldestAge })),
        );
      } catch (err) {
        this.logger.warn({ err }, 'Could not collect settlement metrics');
      }
    };
    meter.addBatchObservableCallback(callback, [count, age]);
    this.stop = () => meter.removeBatchObservableCallback(callback, [count, age]);
  }

  openCases(): Promise<PayoutCaseStats[]> {
    return this.prisma.$queryRaw<PayoutCaseStats[]>`
      SELECT kind, count(*)::int AS count,
             EXTRACT(EPOCH FROM now() - min(created_at))::float8 AS "oldestAge"
        FROM settlement_payout_cases
       WHERE status <> 'RESOLVED'
       GROUP BY kind`;
  }

  beforeApplicationShutdown(): void {
    this.stop?.();
  }
}
