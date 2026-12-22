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

/**
 * `payments.reconciliation.escalated` (kind, status): cases waiting for a person, and
 * `payments.reconciliation.open` / `.open_oldest_age` (kind): every unresolved case, such as a
 * payment or refund with an unknown outcome. Read when metrics are collected. Worker only, like the
 * queue gauges; nothing when telemetry is off.
 */
@Injectable()
export class ReconciliationMetrics implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private stop: (() => void) | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ReconciliationMetrics.name);
  }

  onApplicationBootstrap(): void {
    if (!this.env.OTEL_ENABLED) return;
    const meter = metrics.getMeter('delivery-platform');
    const gauge = meter.createObservableGauge('payments.reconciliation.escalated');
    const feeGauge = meter.createObservableGauge('payments.reconciliation.fee_not_reported');
    const openGauge = meter.createObservableGauge('payments.reconciliation.open');
    const ageGauge = meter.createObservableGauge('payments.reconciliation.open_oldest_age', {
      unit: 's',
    });
    const escalatedSeries = new GaugeSeries(gauge);
    const openSeries = new GaugeSeries(openGauge);
    const ageSeries = new GaugeSeries(ageGauge);
    const observables = [gauge, feeGauge, openGauge, ageGauge];
    const callback: BatchObservableCallback = async (result) => {
      try {
        escalatedSeries.observe(
          result,
          (await this.escalated()).map((row) => ({
            attributes: { kind: row.kind, status: row.status },
            value: row.count,
          })),
        );
        const open = await this.open();
        openSeries.observe(
          result,
          open.map((row) => ({ attributes: { kind: row.kind }, value: row.count })),
        );
        ageSeries.observe(
          result,
          open.map((row) => ({ attributes: { kind: row.kind }, value: row.oldestAge })),
        );
        result.observe(feeGauge, await this.feeNotReported());
      } catch (err) {
        this.logger.warn({ err }, 'Could not collect reconciliation metrics');
      }
    };
    meter.addBatchObservableCallback(callback, observables);
    this.stop = () => meter.removeBatchObservableCallback(callback, observables);
  }

  /** Unresolved cases of every kind, with the age in seconds of the oldest. */
  open(): Promise<{ kind: string; count: number; oldestAge: number }[]> {
    return this.prisma.$queryRaw<{ kind: string; count: number; oldestAge: number }[]>`
      SELECT kind, count(*)::int AS count,
             EXTRACT(EPOCH FROM now() - min(first_seen_at))::float8 AS "oldestAge"
        FROM payment_reconciliation_cases
       WHERE status <> 'RESOLVED'
       GROUP BY kind`;
  }

  escalated(): Promise<{ kind: string; status: string; count: number }[]> {
    return this.prisma.$queryRaw<{ kind: string; status: string; count: number }[]>`
      SELECT kind, status, count(*)::int AS count FROM payment_reconciliation_cases
       WHERE status IN ('ESCALATED', 'RESOLUTION_PROPOSED')
       GROUP BY kind, status`;
  }

  /** Captures whose processing fee the provider never reported, not yet settled (§4.7). */
  async feeNotReported(): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM payment_reconciliation_cases
       WHERE kind = 'FEE_NOT_REPORTED' AND status <> 'RESOLVED'`;
    return rows[0]?.count ?? 0;
  }

  beforeApplicationShutdown(): void {
    this.stop?.();
  }
}
