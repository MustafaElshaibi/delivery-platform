import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import type { AccountCode } from '../domain/account-catalogue.js';
import type { LedgerSide } from '../domain/posting-rules.js';

/**
 * The ledger's read port for settlement (ADR-0038, settlement-lifecycle §1). Every method runs in
 * the caller's transaction and is scoped to one market, currency, owner type and set of codes.
 *
 * "Unclaimed" is an anti-join on `settlement_entry_claims`, the settlement table that holds a
 * foreign key into `ledger_entries` (the one documented cross-module reference): filtering in the
 * caller would mean reading every entry ever posted.
 */
export interface SettlementScope {
  marketId: string;
  currency: string;
  ownerType: 'MERCHANT' | 'COURIER';
  codes: readonly AccountCode[];
}

export interface UnclaimedEntry {
  entryId: string;
  transactionId: string;
  accountCode: string;
  side: LedgerSide;
  amountMinor: bigint;
  occurredAt: Date;
  kind: string;
  sourceType: string;
  sourceId: string;
  /** `metadata.orderId` of the posting when it names one. */
  orderId: string | null;
}

export interface OwnerAmount {
  ownerId: string;
  /** Credit minus debit: positive = the platform owes the owner. */
  amountMinor: bigint;
}

/** One posted transaction of a settlement kind, for the payout report (T-SETTLEMENT-005). */
export interface PostingSummary {
  transactionId: string;
  marketId: string | null;
  /** Of a reversal: the kind of the posting it reverses. */
  kind: string;
  reversal: boolean;
  sourceId: string;
  occurredAt: Date;
  /** Sum of the debit lines. */
  amountMinor: bigint;
}

type PostingRow = Omit<PostingSummary, 'amountMinor'> & { amount: string };

const selectPostings = (where: Prisma.Sql, limit: Prisma.Sql) => Prisma.sql`
  SELECT t.id::text AS "transactionId", t.market_id::text AS "marketId",
    COALESCE(r.kind, t.kind) AS kind, (t.reverses_id IS NOT NULL) AS reversal,
    t.source_id AS "sourceId", t.occurred_at AS "occurredAt",
    COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT'), 0)::text AS amount
  FROM ledger_transactions t
  LEFT JOIN ledger_transactions r ON r.id = t.reverses_id
  JOIN ledger_entries e ON e.transaction_id = t.id
  WHERE ${where}
  GROUP BY t.id, r.kind
  ORDER BY t.occurred_at, t.id ${limit}`;

const postingOf = ({ amount, ...row }: PostingRow): PostingSummary => ({
  ...row,
  amountMinor: BigInt(amount),
});

const UNCLAIMED = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM settlement_entry_claims c WHERE c.ledger_entry_id = e.id)`;

function accounts(scope: SettlementScope) {
  return Prisma.sql`a.market_id = ${scope.marketId}::uuid AND a.currency = ${scope.currency}
    AND a.owner_type::text = ${scope.ownerType} AND a.code = ANY(${[...scope.codes]}::text[])`;
}

@Injectable()
export class LedgerSettlementReader {
  /** Owners with at least one unclaimed entry up to the cutoff (inclusive). */
  async ownersWithUnclaimed(
    db: TransactionClient,
    scope: SettlementScope,
    cutoff: Date,
  ): Promise<string[]> {
    const rows = await db.$queryRaw<{ owner_id: string }[]>`
      SELECT DISTINCT a.owner_id::text AS owner_id
      FROM ledger_accounts a
      JOIN ledger_entries e ON e.account_id = a.id
      JOIN ledger_transactions t ON t.id = e.transaction_id
      WHERE ${accounts(scope)} AND t.occurred_at <= ${cutoff} AND ${UNCLAIMED}
      ORDER BY 1`;
    return rows.map((r) => r.owner_id);
  }

  /**
   * One owner's unclaimed entries up to the cutoff, ordered by (occurred_at, entry id). No lower
   * bound: an entry that committed late is taken by the next statement.
   */
  async unclaimedEntries(
    db: TransactionClient,
    scope: SettlementScope,
    ownerId: string,
    cutoff: Date,
  ): Promise<UnclaimedEntry[]> {
    return db.$queryRaw<UnclaimedEntry[]>`
      SELECT e.id::text AS "entryId", t.id::text AS "transactionId", a.code AS "accountCode",
        e.direction::text AS side, e.amount_minor AS "amountMinor", t.occurred_at AS "occurredAt",
        t.kind, t.source_type AS "sourceType", t.source_id AS "sourceId",
        CASE WHEN t.metadata->>'orderId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             THEN t.metadata->>'orderId' END AS "orderId"
      FROM ledger_accounts a
      JOIN ledger_entries e ON e.account_id = a.id
      JOIN ledger_transactions t ON t.id = e.transaction_id
      WHERE ${accounts(scope)} AND a.owner_id = ${ownerId}::uuid AND t.occurred_at <= ${cutoff}
        AND ${UNCLAIMED}
      ORDER BY t.occurred_at, e.id`;
  }

  /** The entries a posting made on one owner's accounts, to claim a settlement posting. */
  async entryIdsOfTransaction(
    db: TransactionClient,
    scope: SettlementScope,
    ownerId: string,
    transactionId: string,
  ): Promise<string[]> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT e.id::text AS id
      FROM ledger_entries e
      JOIN ledger_accounts a ON a.id = e.account_id
      WHERE e.transaction_id = ${transactionId}::uuid AND a.owner_id = ${ownerId}::uuid
        AND ${accounts(scope)}
      ORDER BY e.id`;
    return rows.map((r) => r.id);
  }

  /**
   * The market's postings of the kinds, and the reversals of those kinds, whose occurrence time is
   * within the period (inclusive), oldest first. Keyset pages: pass the last row as `after`.
   */
  async postingsInPeriod(
    db: TransactionClient,
    filter: { marketId: string; kinds: readonly string[]; from: Date; to: Date },
    after: PostingSummary | undefined,
    limit: number,
  ): Promise<PostingSummary[]> {
    const next = after
      ? Prisma.sql`AND (t.occurred_at, t.id) > (${after.occurredAt}::timestamptz, ${after.transactionId}::uuid)`
      : Prisma.empty;
    const rows = await db.$queryRaw<PostingRow[]>(
      selectPostings(
        Prisma.sql`t.market_id = ${filter.marketId}::uuid
          AND t.occurred_at >= ${filter.from} AND t.occurred_at <= ${filter.to}
          AND COALESCE(r.kind, t.kind) = ANY(${[...filter.kinds]}::text[]) ${next}`,
        Prisma.sql`LIMIT ${limit}`,
      ),
    );
    return rows.map(postingOf);
  }

  /** The postings with these ids, whatever their time or market; unknown ids are absent. */
  async postingsById(db: TransactionClient, ids: readonly string[]): Promise<PostingSummary[]> {
    if (ids.length === 0) return [];
    const rows = await db.$queryRaw<PostingRow[]>(
      selectPostings(Prisma.sql`t.id = ANY(${[...ids]}::uuid[])`, Prisma.empty),
    );
    return rows.map(postingOf);
  }

  /** One owner's signed position over the whole books (credit minus debit; 0 with no entry). */
  async positionOf(
    db: TransactionClient,
    scope: SettlementScope,
    ownerId: string,
  ): Promise<bigint> {
    const rows = await this.sum(db, scope, Prisma.sql`a.owner_id = ${ownerId}::uuid`);
    return rows[0]?.amountMinor ?? 0n;
  }

  /** Signed position per owner over the whole books. */
  positions(db: TransactionClient, scope: SettlementScope): Promise<OwnerAmount[]> {
    return this.sum(db, scope, Prisma.sql`TRUE`);
  }

  /** Signed effect per owner of the entries no statement has claimed, whatever their time. */
  unclaimedEffects(db: TransactionClient, scope: SettlementScope): Promise<OwnerAmount[]> {
    return this.sum(db, scope, UNCLAIMED);
  }

  private sum(db: TransactionClient, scope: SettlementScope, where: Prisma.Sql) {
    return db.$queryRaw<OwnerAmount[]>`
      SELECT a.owner_id::text AS "ownerId",
        SUM(CASE WHEN e.direction = 'CREDIT' THEN e.amount_minor ELSE -e.amount_minor END)::bigint
          AS "amountMinor"
      FROM ledger_accounts a
      JOIN ledger_entries e ON e.account_id = a.id
      WHERE ${accounts(scope)} AND ${where}
      GROUP BY a.owner_id`;
  }
}
