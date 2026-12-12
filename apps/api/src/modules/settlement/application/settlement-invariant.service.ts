import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { LedgerSettlementReader, type OwnerAmount } from '../../ledger/ledger.public.js';
import {
  invariantDifference,
  type PositionParts,
  type Stream,
  STREAM_SPECS,
} from '../domain/statement.js';

export interface PartyPosition extends PositionParts {
  partyId: string;
}

export interface InvariantReport {
  parties: PartyPosition[];
  /** Parties whose books and statements disagree. */
  mismatches: (PartyPosition & { differenceMinor: bigint })[];
  /** Statements whose period claims, entry lines and period net disagree. */
  statementIds: string[];
}

/**
 * The §4.5 invariant for one market and stream, read in one snapshot. Read-only: nothing is ever
 * corrected automatically. The nightly job that alerts on it is a later slice.
 */
@Injectable()
export class SettlementInvariantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerSettlementReader,
  ) {}

  async check(marketId: string, stream: Stream): Promise<InvariantReport> {
    return this.prisma.$transaction(
      async (tx) => {
        const market = await tx.market.findUnique({
          where: { id: marketId },
          select: { currencyCode: true },
        });
        if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
        const spec = STREAM_SPECS[stream];
        const scope = {
          marketId,
          currency: market.currencyCode,
          ownerType: spec.partyType,
          codes: spec.codes,
        };
        const positions = await this.ledger.positions(tx, scope);
        const unclaimed = await this.ledger.unclaimedEffects(tx, scope);
        // A source is "carried" only once its carrier is approved; until then it is still open.
        const open = await tx.$queryRaw<{ partyId: string; outstanding: bigint; drafts: bigint }[]>`
          SELECT s.party_id::text AS "partyId",
            COALESCE(SUM(s.net_minor - s.paid_minor + s.collected_minor)
              FILTER (WHERE s.status NOT IN ('DRAFT', 'PENDING_APPROVAL') AND NOT EXISTS (
                SELECT 1 FROM settlement_carries c
                JOIN settlement_statements t ON t.id = c.to_statement_id
                WHERE c.from_statement_id = s.id
                  AND t.status NOT IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED'))), 0)::bigint
              AS outstanding,
            COALESCE(SUM(s.period_net_minor)
              FILTER (WHERE s.status IN ('DRAFT', 'PENDING_APPROVAL')), 0)::bigint AS drafts
          FROM settlement_statements s
          WHERE s.market_id = ${marketId}::uuid AND s.stream = ${stream} AND s.status <> 'VOIDED'
          GROUP BY s.party_id`;
        const broken = await tx.$queryRaw<{ id: string }[]>`
          SELECT s.id::text AS id FROM settlement_statements s
          WHERE s.market_id = ${marketId}::uuid AND s.stream = ${stream} AND s.status <> 'VOIDED'
            AND (s.period_net_minor <> (
                   SELECT COALESCE(SUM(l.effect_minor), 0) FROM settlement_statement_lines l
                   WHERE l.statement_id = s.id AND l.line_type = 'ENTRY')
              OR EXISTS (
                SELECT 1 FROM (SELECT ledger_entry_id FROM settlement_statement_lines
                               WHERE statement_id = s.id AND line_type = 'ENTRY') l
                FULL JOIN (SELECT ledger_entry_id FROM settlement_entry_claims
                           WHERE statement_id = s.id AND claim_type = 'PERIOD') c
                  USING (ledger_entry_id)
                WHERE l.ledger_entry_id IS NULL OR c.ledger_entry_id IS NULL))`;

        const byParty = new Map<string, PartyPosition>();
        const party = (partyId: string) => {
          let found = byParty.get(partyId);
          if (!found) {
            found = {
              partyId,
              ledgerMinor: 0n,
              openOutstandingMinor: 0n,
              draftPeriodNetMinor: 0n,
              unclaimedMinor: 0n,
            };
            byParty.set(partyId, found);
          }
          return found;
        };
        const apply = (rows: OwnerAmount[], field: 'ledgerMinor' | 'unclaimedMinor') => {
          for (const row of rows) party(row.ownerId)[field] = row.amountMinor;
        };
        apply(positions, 'ledgerMinor');
        apply(unclaimed, 'unclaimedMinor');
        for (const row of open) {
          Object.assign(party(row.partyId), {
            openOutstandingMinor: row.outstanding,
            draftPeriodNetMinor: row.drafts,
          });
        }
        const parties = [...byParty.values()];
        return {
          parties,
          statementIds: broken.map((b) => b.id),
          mismatches: parties
            .map((p) => ({ ...p, differenceMinor: invariantDifference(p) }))
            .filter((p) => p.differenceMinor !== 0n),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}
