import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { AccrualPostingService } from './accrual-posting.service.js';

export interface AccrualBackfillOptions {
  dryRun: boolean;
  /** A market id or code; omitted means every market. */
  market?: string;
  /** The deployment environment (NODE_ENV). */
  environment: string;
  /**
   * Production needs this flag AND accounting approval of the accrual rules (they are still
   * DEVELOPMENT rules). Without it the command refuses in production.
   */
  allowProduction?: boolean;
}

export interface AccrualBackfillMarketReport {
  marketId: string;
  marketCode: string;
  additions: { approved: number; alreadyPosted: number; toPost: number; posted: number };
  compensations: { approved: number; alreadyPosted: number; toPost: number; posted: number };
}

const BATCH = 200;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
// A reversed addition is owed nothing, so it is never back-posted.
const NOT_REVERSED = `NOT EXISTS (SELECT 1 FROM courier_pay_addition_reversals v
  WHERE v.addition_id = a.id AND v.status = 'APPROVED')`;
const UNPOSTED_ADDITIONS = `
  SELECT a.id FROM courier_pay_additions a
  WHERE a.status = 'APPROVED' AND ${NOT_REVERSED} AND a.market_id = $1::uuid AND a.id > $2::uuid
    AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t.source_type = 'courier_pay_addition'
      AND t.kind = 'courier.addition_accrued' AND t.source_id = a.id::text)
  ORDER BY a.id LIMIT ${BATCH}`;
const UNPOSTED_COMPENSATIONS = `
  SELECT c.id FROM compensation_proposals c
  WHERE c.status = 'APPROVED' AND c.market_id = $1::uuid AND c.id > $2::uuid
    AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t.source_type = 'compensation_proposal'
      AND t.kind = 'compensation.accrued' AND t.source_id = c.id::text)
  ORDER BY c.id LIMIT ${BATCH}`;

/**
 * Back-posts the additions and compensation approved before R3 (D-040), once. Each row posts in
 * its own transaction through the same path as a live approval, so it is idempotent: the ledger's
 * permanent key makes a re-run find nothing to do. A back-posted transaction is dated when it is
 * written; `metadata.backfill = true` and `metadata.originalApprovedAt` carry the original time.
 */
@Injectable()
export class AccrualBackfillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accruals: AccrualPostingService,
    private readonly audit: AuditLogService,
  ) {}

  async run(options: AccrualBackfillOptions): Promise<AccrualBackfillMarketReport[]> {
    if (options.environment === 'production' && !options.dryRun && !options.allowProduction) {
      throw new DomainError(
        'FORBIDDEN',
        'BACKFILL_REFUSED_IN_PRODUCTION',
        'Back-posting accruals is refused in production: the accrual rules are not accounting-approved.',
      );
    }
    const markets = await this.markets(options.market);
    const reports: AccrualBackfillMarketReport[] = [];
    for (const market of markets) {
      const report: AccrualBackfillMarketReport = {
        marketId: market.id,
        marketCode: market.code,
        additions: await this.counts('courier_pay_addition', market.id),
        compensations: await this.counts('compensation_proposal', market.id),
      };
      if (!options.dryRun) {
        report.additions.posted = await this.postAdditions(market.id);
        report.compensations.posted = await this.postCompensations(market.id);
        await this.audit.record({
          actorType: 'SYSTEM',
          actorId: null,
          action: 'ledger.accruals_backfilled',
          resourceType: 'market',
          resourceId: market.id,
          metadata: {
            additionsPosted: report.additions.posted,
            compensationsPosted: report.compensations.posted,
            environment: options.environment,
          },
        });
      }
      reports.push(report);
    }
    return reports;
  }

  private async markets(filter?: string) {
    const all = await this.prisma.market.findMany({
      select: { id: true, code: true },
      orderBy: { code: 'asc' },
    });
    if (!filter) return all;
    const found = all.filter((m) => m.id === filter || m.code === filter);
    if (found.length === 0) {
      throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', `Unknown market ${filter}.`);
    }
    return found;
  }

  private async counts(
    sourceType: 'courier_pay_addition' | 'compensation_proposal',
    marketId: string,
  ) {
    const table =
      sourceType === 'courier_pay_addition' ? 'courier_pay_additions' : 'compensation_proposals';
    const kind =
      sourceType === 'courier_pay_addition' ? 'courier.addition_accrued' : 'compensation.accrued';
    const rows = await this.prisma.$queryRawUnsafe<{ approved: bigint; posted: bigint }[]>(
      `SELECT count(*) AS approved,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ledger_transactions t
                WHERE t.source_type = '${sourceType}' AND t.kind = '${kind}'
                  AND t.source_id = r.id::text)) AS posted
       FROM ${table} r WHERE r.status = 'APPROVED' AND r.market_id = $1::uuid ${
         sourceType === 'courier_pay_addition'
           ? `AND NOT EXISTS (SELECT 1 FROM courier_pay_addition_reversals v
                WHERE v.addition_id = r.id AND v.status = 'APPROVED')`
           : ''
       }`,
      marketId,
    );
    const approved = Number(rows[0]!.approved);
    const alreadyPosted = Number(rows[0]!.posted);
    return { approved, alreadyPosted, toPost: approved - alreadyPosted, posted: 0 };
  }

  private async postAdditions(marketId: string): Promise<number> {
    let posted = 0;
    let after = NIL_UUID;
    for (;;) {
      const ids = (
        await this.prisma.$queryRawUnsafe<{ id: string }[]>(UNPOSTED_ADDITIONS, marketId, after)
      ).map((r) => r.id);
      if (ids.length === 0) return posted;
      after = ids[ids.length - 1]!;
      for (const id of ids) {
        posted += await this.prisma.$transaction(async (tx) => {
          // The row lock orders this with a reversal being approved.
          await tx.$queryRaw`SELECT id FROM courier_pay_additions WHERE id = ${id}::uuid FOR UPDATE`;
          const reversed = await tx.courierPayAdditionReversal.count({
            where: { additionId: id, status: 'APPROVED' },
          });
          if (reversed > 0) return 0;
          const row = await tx.courierPayAddition.findUniqueOrThrow({ where: { id } });
          const result = await this.accruals.postAddition(tx, row, {
            backfill: true,
            originalApprovedAt: (row.decidedAt ?? row.createdAt).toISOString(),
          });
          return result && !result.replayed ? 1 : 0;
        });
      }
    }
  }

  private async postCompensations(marketId: string): Promise<number> {
    let posted = 0;
    let after = NIL_UUID;
    for (;;) {
      const ids = (
        await this.prisma.$queryRawUnsafe<{ id: string }[]>(UNPOSTED_COMPENSATIONS, marketId, after)
      ).map((r) => r.id);
      if (ids.length === 0) return posted;
      after = ids[ids.length - 1]!;
      for (const id of ids) {
        posted += await this.prisma.$transaction(async (tx) => {
          const row = await tx.compensationProposal.findUniqueOrThrow({ where: { id } });
          const result = await this.accruals.postCompensation(tx, row, {
            backfill: true,
            originalApprovedAt: (row.decidedAt ?? row.proposedAt).toISOString(),
          });
          return result && !result.replayed ? 1 : 0;
        });
      }
    }
  }
}
