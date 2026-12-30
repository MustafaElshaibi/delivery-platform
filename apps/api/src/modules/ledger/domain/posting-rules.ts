import { DomainError, type ErrorDetail } from '../../../common/errors/domain-error.js';

/**
 * Double-entry posting rules (D-013, ADR-0009). Framework-free.
 *
 * These checks run in the application before anything is written. PostgreSQL enforces the same
 * invariants again (deferred balance trigger, CHECKs, composite FK), so a bug here can never
 * produce an unbalanced or mutable ledger.
 *
 * Deliberately absent: the chart of accounts and the business postings (orders, commissions,
 * cash custody). Those wait for D-011/D-012; nothing commercial is hard-coded here.
 */

export type LedgerSide = 'DEBIT' | 'CREDIT';
export type LedgerOwnerType = 'PLATFORM' | 'MERCHANT' | 'COURIER' | 'CUSTOMER' | 'EMPLOYEE';

export interface PostingLine {
  accountId: string;
  direction: LedgerSide;
  /** Minor units (D-003). Always positive; the direction carries the sign. */
  amountMinor: bigint;
  /** ISO 4217 code; must equal the account's currency. */
  currency: string;
}

/** Hygiene limit, not a business value: no real posting needs more lines. */
export const MAX_POSTING_LINES = 100;
/** PostgreSQL BIGINT upper bound. */
export const MAX_AMOUNT_MINOR = 9_223_372_036_854_775_807n;

const CURRENCY = /^[A-Z]{3}$/;
const ACCOUNT_CODE = /^[a-z][a-z0-9_.]{1,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(code: string, message: string, details: ErrorDetail[] = []): DomainError {
  return new DomainError('INVALID_INPUT', code, message, details);
}

/** Validates the shape of a posting and that debits equal credits in every currency. */
export function validatePosting(lines: readonly PostingLine[]): void {
  if (lines.length < 2) {
    throw invalid('LEDGER_POSTING_TOO_SHORT', 'A posting needs at least two lines.');
  }
  if (lines.length > MAX_POSTING_LINES) {
    throw invalid(
      'LEDGER_POSTING_TOO_LONG',
      `A posting may have at most ${MAX_POSTING_LINES} lines.`,
    );
  }

  const totals = new Map<string, { debit: bigint; credit: bigint }>();
  lines.forEach((line, i) => {
    const field = `lines[${i}]`;
    if (!UUID.test(line.accountId)) {
      throw invalid('LEDGER_INVALID_LINE', 'Account id is not valid.', [
        { field: `${field}.accountId`, issue: 'must be a UUID' },
      ]);
    }
    if (line.direction !== 'DEBIT' && line.direction !== 'CREDIT') {
      throw invalid('LEDGER_INVALID_LINE', 'Direction is not valid.', [
        { field: `${field}.direction`, issue: 'must be DEBIT or CREDIT' },
      ]);
    }
    if (
      typeof line.amountMinor !== 'bigint' ||
      line.amountMinor <= 0n ||
      line.amountMinor > MAX_AMOUNT_MINOR
    ) {
      throw invalid('LEDGER_INVALID_LINE', 'Amount must be a positive integer in minor units.', [
        { field: `${field}.amountMinor`, issue: 'must be a positive bigint within BIGINT range' },
      ]);
    }
    if (!CURRENCY.test(line.currency)) {
      throw invalid('LEDGER_INVALID_LINE', 'Currency is not valid.', [
        { field: `${field}.currency`, issue: 'must be an ISO 4217 code' },
      ]);
    }
    const t = totals.get(line.currency) ?? { debit: 0n, credit: 0n };
    if (line.direction === 'DEBIT') t.debit += line.amountMinor;
    else t.credit += line.amountMinor;
    totals.set(line.currency, t);
  });

  const unbalanced = [...totals.entries()].filter(([, t]) => t.debit !== t.credit);
  if (unbalanced.length > 0) {
    throw new DomainError(
      'RULE_VIOLATION',
      'LEDGER_UNBALANCED',
      'Debits and credits must be equal for every currency.',
      unbalanced.map(([currency, t]) => ({
        field: currency,
        issue: `debits ${t.debit} ≠ credits ${t.credit}`,
      })),
    );
  }
}

/** The mirror image of a posting: same amounts, opposite directions. */
export function reversalLines(lines: readonly PostingLine[]): PostingLine[] {
  return lines.map((l) => ({ ...l, direction: l.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT' }));
}

const lineKey = (l: PostingLine) => `${l.accountId}|${l.direction}|${l.currency}|${l.amountMinor}`;

/** True when two postings have the same lines, ignoring order (idempotent replay check). */
export function samePostingLines(a: readonly PostingLine[], b: readonly PostingLine[]): boolean {
  if (a.length !== b.length) return false;
  const x = a.map(lineKey).sort();
  const y = b.map(lineKey).sort();
  return x.every((k, i) => k === y[i]);
}

/** Balance in the account's own sign convention: positive means "normal" (e.g. asset debit). */
export function signedBalance(normalSide: LedgerSide, debits: bigint, credits: bigint): bigint {
  return normalSide === 'DEBIT' ? debits - credits : credits - debits;
}

export interface AccountSpec {
  code: string;
  ownerType: LedgerOwnerType;
  ownerId: string | null;
  currency: string;
  /** Settlement market (D-004); its currency must equal `currency`. */
  marketId: string;
  normalSide: LedgerSide;
}

/** Validates an account definition; mirrors the table CHECK constraints. */
export function validateAccountSpec(spec: AccountSpec): void {
  if (!UUID.test(spec.marketId)) {
    throw invalid('LEDGER_INVALID_ACCOUNT', 'Market is not valid.', [
      { field: 'marketId', issue: 'must be a market UUID' },
    ]);
  }
  if (!ACCOUNT_CODE.test(spec.code)) {
    throw invalid('LEDGER_INVALID_ACCOUNT', 'Account code is not valid.', [
      {
        field: 'code',
        issue: 'lowercase letters, digits, "_" or ".", 2–64 chars, starting with a letter',
      },
    ]);
  }
  if (!CURRENCY.test(spec.currency)) {
    throw invalid('LEDGER_INVALID_ACCOUNT', 'Currency is not valid.', [
      { field: 'currency', issue: 'must be an ISO 4217 code' },
    ]);
  }
  const platform = spec.ownerType === 'PLATFORM';
  if (platform !== (spec.ownerId === null) || (spec.ownerId !== null && !UUID.test(spec.ownerId))) {
    throw invalid('LEDGER_INVALID_ACCOUNT', 'Account owner is not valid.', [
      {
        field: 'ownerId',
        issue: 'platform accounts have no owner; every other account needs an owner UUID',
      },
    ]);
  }
}
