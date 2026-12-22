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

/**
 * `payments.reconciliation.escalated` (kind, status): cases waiting for a person, read when metrics
 * are collected. Worker only, like the queue gauges; nothing when telemetry is off.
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
    const callback: BatchObservableCallback = async (result) => {
      try {
        for (const row of await this.escalated()) {
          result.observe(gauge, row.count, { kind: row.kind, status: row.status });
        }
        result.observe(feeGauge, await this.feeNotReported());
      } catch (err) {
        this.logger.warn({ err }, 'Could not collect reconciliation metrics');
      }
    };
    meter.addBatchObservableCallback(callback, [gauge, feeGauge]);
    this.stop = () => meter.removeBatchObservableCallback(callback, [gauge, feeGauge]);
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
