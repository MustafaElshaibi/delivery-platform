import { Inject, Injectable } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { PinoLogger } from 'nestjs-pino';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  RETENTION_CATEGORIES,
  type RetentionCategory,
  type RetentionRule,
  RetentionTargetRegistry,
} from '../../../platform/retention/retention-targets.js';
import {
  type PolicyKey,
  PolicyResolver,
  type PolicyScope,
} from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { RETENTION_SETTINGS, type RetentionSettings } from './retention.settings.js';

/** The policy holding each category's period (per platform, country or market). */
export const RETENTION_POLICY_KEYS = {
  courier_location_pings: 'retention.courier_location_pings',
  payment_webhook_payloads: 'retention.payment_webhook_payloads',
  notification_payloads: 'retention.notification_payloads',
  message_addresses: 'retention.message_addresses',
  delivery_messages: 'retention.delivery_messages',
  courier_latest_positions: 'retention.courier_latest_positions',
  audit_logs: 'retention.audit_logs',
} as const satisfies Record<RetentionCategory, PolicyKey>;

/** Advisory lock: purge batches share it, changing a legal hold takes it exclusively. */
export const HOLDS_LOCK = 'dp-retention-holds';

/** A RUNNING run this old belongs to a process that died. */
const STALE_RUN_HOURS = 6;
const DAY_MS = 86_400_000;

/** Counts and codes only: no identifiers of people or rows. */
const meter = metrics.getMeter('delivery-platform');
const runCount = meter.createCounter('retention.runs');
const purgedCount = meter.createCounter('retention.rows_purged');

export interface EffectiveRetention {
  category: RetentionCategory;
  /** null: the platform value (rows with no market). */
  marketId: string | null;
  marketCode: string | null;
  countryCode: string | null;
  days: number;
  /** Scope the value comes from; null = the built-in default. */
  source: PolicyScope | null;
}

export interface RunDetail {
  marketId: string | null;
  days: number;
  cutoff: string;
  eligible: number;
  held: number;
  deleted: number;
}

export interface RunRequest {
  category: RetentionCategory;
  mode: 'DRY_RUN' | 'PURGE';
  trigger: 'SCHEDULED' | 'MANUAL';
  requestedBy?: string;
}

/**
 * Runs the retention policies (T-OPS-006, D-023, ADR-0029). It decides periods and whether
 * deleting is allowed, and records each run; the owning module deletes its own rows.
 */
@Injectable()
export class RetentionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly targets: RetentionTargetRegistry,
    private readonly policies: PolicyResolver,
    private readonly markets: MarketQueries,
    private readonly audit: AuditLogService,
    @Inject(RETENTION_SETTINGS) private readonly settings: RetentionSettings,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RetentionService.name);
  }

  get purgeAllowed(): boolean {
    return this.settings.purgeAllowed;
  }

  /** The period of every category, for the platform and for each market. */
  async effective(
    categories: readonly RetentionCategory[] = RETENTION_CATEGORIES,
  ): Promise<EffectiveRetention[]> {
    // A fixed number of queries however many markets there are: one for them, one per category.
    const markets = [null, ...(await this.markets.listWithCountry())];
    const contexts = markets.map((market) => ({
      marketId: market?.id,
      countryCode: market?.countryCode,
    }));
    const out: EffectiveRetention[] = [];
    for (const category of categories) {
      const periods = await this.policies.resolveMany(RETENTION_POLICY_KEYS[category], contexts);
      for (const [index, market] of markets.entries()) {
        const resolved = periods[index]!;
        if (!resolved.value) throw new Error(`no retention period for ${category}`);
        out.push({
          category,
          marketId: market?.id ?? null,
          marketCode: market?.code ?? null,
          countryCode: market?.countryCode ?? null,
          days: resolved.value.days,
          source: resolved.source?.scope ?? null,
        });
      }
    }
    return out;
  }

  /** One run per category. */
  async runAll(request: Omit<RunRequest, 'category'>) {
    const runs = [];
    for (const category of RETENTION_CATEGORIES) {
      runs.push(await this.run({ ...request, category }));
    }
    return runs;
  }

  async run(request: RunRequest) {
    const { category, mode } = request;
    await this.failStaleRuns();
    const { id, startedAt } = await this.prisma.retentionRun.create({
      data: {
        category,
        mode,
        trigger: request.trigger,
        requestedBy: request.requestedBy ?? null,
      },
      select: { id: true, startedAt: true },
    });
    try {
      const rules = (await this.effective([category])).map((p) => ({
        marketId: p.marketId,
        countryCode: p.countryCode,
        days: p.days,
        cutoff: new Date(startedAt.getTime() - p.days * DAY_MS),
      }));
      const counts = await this.targets.get(category).count(rules, this.prisma);
      const details: RunDetail[] = rules.map((rule) => {
        const found = counts.find((c) => c.marketId === rule.marketId);
        return {
          marketId: rule.marketId,
          days: rule.days,
          cutoff: rule.cutoff.toISOString(),
          eligible: found?.eligible ?? 0,
          held: found?.held ?? 0,
          deleted: 0,
        };
      });
      await this.prisma.retentionRun.update({
        where: { id },
        data: {
          eligibleCount: details.reduce((n, d) => n + d.eligible, 0),
          heldCount: details.reduce((n, d) => n + d.held, 0),
        },
      });

      const blocked = mode === 'PURGE' && !this.settings.purgeAllowed;
      if (mode === 'PURGE' && !blocked) await this.purge(id, category, rules, details);

      const run = await this.prisma.$transaction(async (tx) => {
        const done = await tx.retentionRun.update({
          where: { id },
          data: {
            status: blocked ? 'BLOCKED' : 'COMPLETED',
            finishedAt: new Date(),
            details: details.map((d) => ({ ...d })),
          },
        });
        if (done.deletedCount > 0) {
          await this.audit.record(
            {
              actorType: 'SYSTEM',
              action: 'retention.purged',
              resourceType: 'retention_run',
              resourceId: id,
              metadata: { category, deleted: done.deletedCount, held: done.heldCount },
            },
            tx,
          );
        }
        return done;
      });
      runCount.add(1, { category, mode, status: run.status });
      this.logger.info(
        {
          runId: id,
          category,
          mode,
          status: run.status,
          eligible: run.eligibleCount,
          held: run.heldCount,
          deleted: run.deletedCount,
        },
        'Retention run',
      );
      return run;
    } catch (error) {
      runCount.add(1, { category, mode, status: 'FAILED' });
      await this.prisma.retentionRun.update({
        where: { id },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        },
      });
      throw error;
    }
  }

  /**
   * Batches until nothing is left. Each batch is its own transaction under the shared holds lock,
   * so once placing a hold has returned, no later delete can miss it.
   */
  private async purge(
    runId: string,
    category: RetentionCategory,
    rules: readonly RetentionRule[],
    details: RunDetail[],
  ): Promise<void> {
    const target = this.targets.get(category);
    const { batchSize } = this.settings;
    let total: number;
    do {
      const batch = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${HOLDS_LOCK}))`;
        const rows = await target.deleteBatch(rules, batchSize, tx);
        // Counted with the delete, so a crash never loses what was already removed.
        await tx.retentionRun.update({
          where: { id: runId },
          data: { deletedCount: { increment: rows.reduce((n, r) => n + r.deleted, 0) } },
        });
        return rows;
      });
      total = 0;
      purgedCount.add(
        batch.reduce((n, r) => n + r.deleted, 0),
        { category },
      );
      for (const row of batch) {
        total += row.deleted;
        const detail = details.find((d) => d.marketId === row.marketId);
        if (detail) detail.deleted += row.deleted;
      }
    } while (total === batchSize);
  }

  private async failStaleRuns(): Promise<void> {
    await this.prisma.retentionRun.updateMany({
      where: {
        status: 'RUNNING',
        startedAt: { lt: new Date(Date.now() - STALE_RUN_HOURS * 3_600_000) },
      },
      data: { status: 'FAILED', finishedAt: new Date(), error: 'The run did not finish.' },
    });
  }

  runs(limit: number, category?: RetentionCategory) {
    return this.prisma.retentionRun.findMany({
      where: category ? { category } : {},
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
  }
}
