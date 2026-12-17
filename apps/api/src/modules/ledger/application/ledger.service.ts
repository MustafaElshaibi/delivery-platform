import { Injectable } from '@nestjs/common';
import { catalogueAccount } from '../domain/account-catalogue.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { orderedUuids } from '../../../common/ids/ordered-uuid.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  type AccountSpec,
  type LedgerOwnerType,
  type LedgerSide,
  type PostingLine,
  reversalLines,
  samePostingLines,
  signedBalance,
  validateAccountSpec,
  validatePosting,
} from '../domain/posting-rules.js';

export interface LedgerAccountView extends AccountSpec {
  id: string;
}

export type LedgerMetadata = Record<string, string | number | boolean | null>;

export interface PostingInput {
  /** What happened, e.g. a business event name. Part of the idempotency key. */
  kind: string;
  /** The business record that caused it (type + id). Part of the idempotency key. */
  sourceType: string;
  sourceId: string;
  /** Settlement market (D-004): every line's account must belong to it. */
  marketId: string;
  lines: PostingLine[];
  description?: string;
  metadata?: LedgerMetadata;
  /** The posting rule and version that produced the lines (PostingService only). */
  rule?: { key: string; version: number };
}

export interface PostingResult {
  transactionId: string;
  /** True when an identical posting already existed and nothing new was written. */
  replayed: boolean;
  /**
   * The ids of the entries this call wrote, in the order of its lines. Absent on a replay: nothing
   * was written.
   */
  entryIds?: string[];
}

export interface LedgerTransactionView {
  id: string;
  kind: string;
  sourceType: string;
  sourceId: string;
  description: string | null;
  marketId: string | null;
  reversesId: string | null;
  reversedById: string | null;
  /** Null for postings recorded before the registry (replayed with version 1). */
  ruleKey: string | null;
  ruleVersion: number | null;
  occurredAt: Date;
  lines: PostingLine[];
}

export interface AccountBalance {
  accountId: string;
  currency: string;
  normalSide: LedgerSide;
  debitsMinor: bigint;
  creditsMinor: bigint;
  /** Signed by the account's normal side (positive = normal balance). */
  balanceMinor: bigint;
}

/** Reserved source for reversals: business callers cannot post with it. */
export const REVERSAL_SOURCE_TYPE = 'ledger_transaction';
export const REVERSAL_KIND = 'ledger.reversal';

const IDENTIFIER = /^[a-z][a-z0-9_.]{1,99}$/;

interface TransactionHeader {
  kind: string;
  sourceType: string;
  sourceId: string;
  description: string | null;
  metadata: LedgerMetadata;
  marketId: string;
  reversesId: string | null;
  ruleKey: string | null;
  ruleVersion: number | null;
}

/**
 * Minimal double-entry ledger engine (T-LEDGER-001, D-013, ADR-0009).
 *
 * Every write takes the caller's transaction client: a posting must commit atomically with the
 * business change that caused it, and the database only accepts entries written in the same DB
 * transaction as their ledger transaction. Requires READ COMMITTED (the Prisma default) so an
 * idempotent replay can see a concurrent winner's committed row.
 *
 * No business postings live here; they arrive with D-011 (chart of accounts) and D-012.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /** Returns the account for (code, owner, currency, market), creating it on first use. */
  async ensureAccount(tx: TransactionClient, spec: AccountSpec): Promise<LedgerAccountView> {
    validateAccountSpec(spec);
    const definition = catalogueAccount(spec.code);
    if (
      definition &&
      (definition.owner !== spec.ownerType || definition.normalSide !== spec.normalSide)
    ) {
      throw new DomainError(
        'INVALID_INPUT',
        'LEDGER_ACCOUNT_MISMATCH',
        'Account definition differs from the catalogue.',
      );
    }
    await tx.ledgerAccount.createManyAndReturn({ data: [spec], skipDuplicates: true });
    const row = await tx.ledgerAccount.findFirst({
      where: {
        code: spec.code,
        ownerType: spec.ownerType,
        ownerId: spec.ownerId,
        currency: spec.currency,
        marketId: spec.marketId,
      },
    });
    if (!row) throw new Error('ledger account vanished after insert');
    if (row.normalSide !== spec.normalSide) {
      throw new DomainError(
        'CONFLICT',
        'LEDGER_ACCOUNT_MISMATCH',
        `Account ${spec.code} already exists with normal side ${row.normalSide}.`,
      );
    }
    return {
      id: row.id,
      code: row.code,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      currency: row.currency,
      marketId: spec.marketId,
      normalSide: row.normalSide,
    };
  }

  /**
   * Records a balanced posting once per (sourceType, sourceId, kind). Replaying the same lines
   * returns the original transaction; different lines under the same key are a conflict.
   */
  async post(tx: TransactionClient, input: PostingInput): Promise<PostingResult> {
    for (const [field, value] of [
      ['kind', input.kind],
      ['sourceType', input.sourceType],
    ] as const) {
      if (!IDENTIFIER.test(value)) {
        throw new DomainError('INVALID_INPUT', 'LEDGER_INVALID_POSTING', `${field} is not valid.`, [
          { field, issue: 'lowercase letters, digits, "_" or ".", 2–100 chars' },
        ]);
      }
    }
    if (input.sourceId.trim().length === 0 || input.sourceId.length > 200) {
      throw new DomainError('INVALID_INPUT', 'LEDGER_INVALID_POSTING', 'sourceId is not valid.', [
        { field: 'sourceId', issue: '1–200 characters' },
      ]);
    }
    if (input.sourceType === REVERSAL_SOURCE_TYPE) {
      throw new DomainError(
        'INVALID_INPUT',
        'LEDGER_INVALID_POSTING',
        'Reversals are recorded with reverse(), not post().',
      );
    }
    return this.write(tx, {
      header: {
        kind: input.kind,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        description: input.description ?? null,
        metadata: input.metadata ?? {},
        marketId: input.marketId,
        reversesId: null,
        ruleKey: input.rule?.key ?? null,
        ruleVersion: input.rule?.version ?? null,
      },
      lines: input.lines,
    });
  }

  /**
   * Posts the mirror image of a transaction. A transaction is reversed at most once (replays
   * return the same reversal) and a reversal itself cannot be reversed.
   */
  async reverse(
    tx: TransactionClient,
    input: { transactionId: string; reason: string },
  ): Promise<PostingResult> {
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > 500) {
      throw new DomainError('INVALID_INPUT', 'LEDGER_INVALID_POSTING', 'A reason is required.', [
        { field: 'reason', issue: '1–500 characters' },
      ]);
    }
    const original = await this.getTransaction(input.transactionId, tx);
    if (!original) {
      throw new DomainError(
        'NOT_FOUND',
        'LEDGER_TRANSACTION_NOT_FOUND',
        'Ledger transaction not found.',
      );
    }
    if (original.marketId === null) {
      throw new DomainError(
        'RULE_VIOLATION',
        'LEDGER_MARKET_REQUIRED',
        'Transactions recorded before markets existed cannot be reversed through the service.',
      );
    }
    if (original.reversesId !== null) {
      throw new DomainError(
        'RULE_VIOLATION',
        'LEDGER_REVERSAL_NOT_REVERSIBLE',
        'A reversal cannot be reversed; post the corrected business event instead.',
      );
    }
    return this.write(tx, {
      header: {
        kind: REVERSAL_KIND,
        sourceType: REVERSAL_SOURCE_TYPE,
        sourceId: original.id,
        description: reason,
        metadata: { reason },
        marketId: original.marketId,
        reversesId: original.id,
        ruleKey: null,
        ruleVersion: null,
      },
      lines: reversalLines(original.lines),
      // A second reverse() with another reason is still the same reversal.
      ignoreDescriptionOnReplay: true,
    });
  }

  async getTransaction(
    id: string,
    db: TransactionClient = this.prisma,
  ): Promise<LedgerTransactionView | null> {
    const row = await db.ledgerTransaction.findUnique({
      where: { id },
      include: { entries: true, reversedBy: { select: { id: true } } },
    });
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      description: row.description,
      marketId: row.marketId,
      reversesId: row.reversesId,
      reversedById: row.reversedBy?.id ?? null,
      ruleKey: row.ruleKey,
      ruleVersion: row.ruleVersion,
      occurredAt: row.occurredAt,
      lines: row.entries.map((e) => ({
        accountId: e.accountId,
        direction: e.direction,
        amountMinor: e.amountMinor,
        currency: e.currency,
      })),
    };
  }

  /** Whether a posting exists for this source (the ledger's own duplicate key). */
  async hasPosting(
    kind: string,
    sourceType: string,
    sourceId: string,
    db: TransactionClient = this.prisma,
  ): Promise<boolean> {
    const n = await db.ledgerTransaction.count({ where: { kind, sourceType, sourceId } });
    return n > 0;
  }

  /**
   * Balance (signed by the account's normal side) of the account named by code, owner, market and
   * currency; 0 when it was never used.
   */
  async balanceOf(
    spec: {
      code: string;
      ownerType: LedgerOwnerType;
      ownerId: string | null;
      marketId: string;
      currency: string;
    },
    db: TransactionClient = this.prisma,
  ): Promise<bigint> {
    const account = await db.ledgerAccount.findFirst({
      where: {
        code: spec.code,
        ownerType: spec.ownerType,
        ownerId: spec.ownerId,
        marketId: spec.marketId,
        currency: spec.currency,
      },
      select: { id: true },
    });
    if (!account) return 0n;
    return (await this.balance(account.id, db)).balanceMinor;
  }

  async balance(accountId: string, db: TransactionClient = this.prisma): Promise<AccountBalance> {
    const account = await db.ledgerAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new DomainError('NOT_FOUND', 'LEDGER_ACCOUNT_NOT_FOUND', 'Ledger account not found.');
    }
    const sums = await db.ledgerEntry.groupBy({
      by: ['direction'],
      where: { accountId },
      _sum: { amountMinor: true },
    });
    const total = (side: LedgerSide) =>
      sums.find((s) => s.direction === side)?._sum.amountMinor ?? 0n;
    const debitsMinor = total('DEBIT');
    const creditsMinor = total('CREDIT');
    return {
      accountId,
      currency: account.currency,
      normalSide: account.normalSide,
      debitsMinor,
      creditsMinor,
      balanceMinor: signedBalance(account.normalSide, debitsMinor, creditsMinor),
    };
  }

  private async write(
    tx: TransactionClient,
    args: { header: TransactionHeader; lines: PostingLine[]; ignoreDescriptionOnReplay?: boolean },
  ): Promise<PostingResult> {
    const { header, lines } = args;
    validatePosting(lines);
    await this.assertAccounts(tx, lines, header.marketId);

    // ON CONFLICT DO NOTHING: a concurrent identical posting waits for the winner instead of
    // aborting this transaction with a unique violation.
    const created = await tx.ledgerTransaction.createManyAndReturn({
      data: [header],
      skipDuplicates: true,
      select: { id: true },
    });
    const inserted = created[0];
    if (inserted) {
      const entryIds = orderedUuids(lines.length);
      await tx.ledgerEntry.createMany({
        data: lines.map((l, i) => ({ ...l, id: entryIds[i]!, transactionId: inserted.id })),
      });
      return { transactionId: inserted.id, replayed: false, entryIds };
    }

    const existing = await tx.ledgerTransaction.findUnique({
      where: {
        sourceType_sourceId_kind: {
          sourceType: header.sourceType,
          sourceId: header.sourceId,
          kind: header.kind,
        },
      },
      select: { id: true },
    });
    if (!existing) throw new Error('ledger transaction conflict without an existing row');
    const stored = await this.getTransaction(existing.id, tx);
    const same =
      stored !== null &&
      stored.reversesId === header.reversesId &&
      stored.marketId === header.marketId &&
      (args.ignoreDescriptionOnReplay === true || stored.description === header.description) &&
      samePostingLines(stored.lines, lines);
    if (!same) {
      throw new DomainError(
        'CONFLICT',
        'LEDGER_POSTING_CONFLICT',
        'A different posting was already recorded for this source and kind.',
      );
    }
    return { transactionId: existing.id, replayed: true };
  }

  /** Every account exists, is in the posting's market, and has the line's currency. */
  private async assertAccounts(
    tx: TransactionClient,
    lines: PostingLine[],
    marketId: string,
  ): Promise<void> {
    const ids = [...new Set(lines.map((l) => l.accountId))];
    const accounts = await tx.ledgerAccount.findMany({
      where: { id: { in: ids } },
      select: { id: true, currency: true, marketId: true },
    });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    lines.forEach((line, i) => {
      const account = byId.get(line.accountId);
      const currency = account?.currency;
      if (account && account.marketId !== marketId) {
        throw new DomainError(
          'RULE_VIOLATION',
          'LEDGER_MARKET_MISMATCH',
          'A line account belongs to a different market than the posting.',
          [{ field: `lines[${i}].accountId`, issue: 'account is in another market' }],
        );
      }
      if (currency === undefined) {
        throw new DomainError(
          'NOT_FOUND',
          'LEDGER_ACCOUNT_NOT_FOUND',
          'Ledger account not found.',
          [{ field: `lines[${i}].accountId`, issue: 'unknown account' }],
        );
      }
      if (currency !== line.currency) {
        throw new DomainError(
          'RULE_VIOLATION',
          'LEDGER_CURRENCY_MISMATCH',
          'A line currency differs from its account currency.',
          [{ field: `lines[${i}].currency`, issue: `account currency is ${currency}` }],
        );
      }
    });
  }
}
