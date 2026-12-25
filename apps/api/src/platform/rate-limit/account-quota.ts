import { DomainError } from '../../common/errors/domain-error.js';

/** Creation quotas are counted over a sliding hour of rows already committed. */
export const QUOTA_WINDOW_MS = 3_600_000;

export const quotaWindowStart = (now = Date.now()) => new Date(now - QUOTA_WINDOW_MS);

/**
 * Per-account creation quota (ASVS 2.4.1). The caller counts the account's own rows in PostgreSQL,
 * in the transaction that would add one and under a lock on the account, so parallel requests and
 * several instances cannot pass it, and it holds when Redis is down. A replayed idempotent request
 * never reaches the count, so a client retrying on a poor connection uses up nothing.
 */
export function assertUnderHourlyQuota(
  created: number,
  limit: number,
  code: string,
  message: string,
): void {
  if (created < limit) return;
  throw new DomainError('RATE_LIMITED', code, message, [{ issue: `at most ${limit} per hour` }]);
}
