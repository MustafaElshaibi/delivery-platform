import { DomainError } from '../../../common/errors/domain-error.js';

/** Longest period a statement or entry report may cover (one leap year). */
export const MAX_REPORT_RANGE_DAYS = 366;
export const DEFAULT_PAGE_SIZE = 100;
export const MAX_PAGE_SIZE = 500;

/** Both ends are inclusive (the trial balance cutoff is inclusive, so closing = trial balance at `to`). */
export function validateReportRange(from: Date, to: Date): void {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
    throw new DomainError(
      'INVALID_INPUT',
      'LEDGER_REPORT_INVALID_RANGE',
      'The end must not precede the start.',
    );
  }
  if (to.getTime() - from.getTime() > MAX_REPORT_RANGE_DAYS * 86_400_000) {
    throw new DomainError(
      'INVALID_INPUT',
      'LEDGER_REPORT_RANGE_TOO_LARGE',
      `The range must not exceed ${MAX_REPORT_RANGE_DAYS} days.`,
    );
  }
}

export interface EntryCursor {
  /** Transaction occurrence time as ISO-8601 (millisecond precision, as stored). */
  t: string;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeCursor(cursor: EntryCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): EntryCursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (typeof value === 'object' && value !== null && 't' in value && 'id' in value) {
      const { t, id } = value as { t: unknown; id: unknown };
      if (
        typeof t === 'string' &&
        typeof id === 'string' &&
        UUID.test(id) &&
        !Number.isNaN(new Date(t).getTime()) &&
        new Date(t).toISOString() === t
      ) {
        return { t, id };
      }
    }
  } catch {
    // fall through to the domain error
  }
  throw new DomainError(
    'INVALID_INPUT',
    'LEDGER_REPORT_INVALID_CURSOR',
    'The cursor is not valid.',
  );
}

/** Balance on the account's normal side from debit and credit totals. */
export function normalBalance(normalSide: string, debit: bigint, credit: bigint): bigint {
  return normalSide === 'DEBIT' ? debit - credit : credit - debit;
}

export function clampPageSize(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_PAGE_SIZE);
}
