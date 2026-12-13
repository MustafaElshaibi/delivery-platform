import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { latestDueCutoff } from '../domain/schedule.js';
import { type Stream, STREAMS } from '../domain/statement.js';
import { RUN_REQUESTED_EVENT, StatementBuilderService } from './statement-builder.service.js';

export const SCHEDULE_POLICIES = {
  MERCHANT: 'settlement.merchant_schedule',
  COURIER_EARNINGS: 'settlement.courier_schedule',
} as const satisfies Record<Stream, string>;

export interface ScheduleFailure {
  marketId: string;
  stream: Stream;
  error: unknown;
}

/**
 * The work behind the worker's two settlement loops (settlement-lifecycle §4.6, §7.4): creating
 * the runs that are due and resuming runs nobody finished. The clock is a parameter.
 */
@Injectable()
export class RunSchedulingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly policies: PolicyResolver,
    private readonly builder: StatementBuilderService,
    private readonly outbox: OutboxWriter,
  ) {}

  /**
   * For every active market and stream with a schedule, creates the run of the latest due cutoff
   * unless it exists. UNIQUE (market, stream, cutoff) makes concurrent schedulers create one.
   * A market that fails does not stop the others.
   */
  async scheduleDueRuns(now: Date): Promise<{ created: string[]; failures: ScheduleFailure[] }> {
    const created: string[] = [];
    const failures: ScheduleFailure[] = [];
    for (const { id: marketId } of await this.markets.list()) {
      if (!(await this.markets.get(marketId))?.active) continue;
      for (const stream of STREAMS) {
        try {
          const runId = await this.scheduleOne(marketId, stream, now);
          if (runId) created.push(runId);
        } catch (error) {
          failures.push({ marketId, stream, error });
        }
      }
    }
    return { created, failures };
  }

  /**
   * Builds runs left PENDING (a lost event) or BUILDING with an expired lease (a crash). A FAILED
   * run is retried only by its event, so a permanent error cannot loop.
   */
  async resumeRuns(
    limit = 20,
    marketId?: string,
  ): Promise<{ resumed: number; failures: unknown[] }> {
    const stale = await this.prisma.settlementRun.findMany({
      where: {
        marketId,
        OR: [{ status: 'PENDING' }, { status: 'BUILDING', leaseUntil: { lt: new Date() } }],
      },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
    const failures: unknown[] = [];
    for (const run of stale) {
      try {
        await this.builder.buildRun(run.id);
      } catch (error) {
        failures.push(error);
      }
    }
    return { resumed: stale.length - failures.length, failures };
  }

  private async scheduleOne(marketId: string, stream: Stream, now: Date): Promise<string | null> {
    const revisions = await this.policies.timeline(SCHEDULE_POLICIES[stream], { marketId });
    const due = latestDueCutoff(revisions, now);
    if (!due) return null;
    return this.prisma.$transaction(async (tx) => {
      const [run] = await tx.settlementRun.createManyAndReturn({
        data: [
          {
            marketId,
            stream,
            cutoffAt: due.cutoffAt,
            trigger: 'SCHEDULED',
            policyRevisionId: due.revisionId,
          },
        ],
        skipDuplicates: true,
        select: { id: true },
      });
      if (!run) return null;
      await this.outbox.append(tx, {
        eventType: RUN_REQUESTED_EVENT,
        aggregateType: 'settlement_run',
        aggregateId: run.id,
        payload: { runId: run.id },
      });
      return run.id;
    });
  }
}
