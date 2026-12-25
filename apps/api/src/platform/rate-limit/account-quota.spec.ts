import { DomainError } from '../../common/errors/domain-error.js';
import { assertUnderHourlyQuota, QUOTA_WINDOW_MS, quotaWindowStart } from './account-quota.js';

describe('Hourly creation quota', () => {
  it('refuses at the limit with the given code, as a 429 kind', () => {
    expect(() => assertUnderHourlyQuota(1, 2, 'X_LIMIT', 'Too many.')).not.toThrow();
    let refused: unknown;
    try {
      assertUnderHourlyQuota(2, 2, 'X_LIMIT', 'Too many.');
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(DomainError);
    expect(refused).toMatchObject({ kind: 'RATE_LIMITED', code: 'X_LIMIT' });
  });

  it('counts the last hour only', () => {
    const now = Date.parse('2026-12-25T12:00:00Z');
    expect(QUOTA_WINDOW_MS).toBe(3_600_000);
    expect(quotaWindowStart(now).toISOString()).toBe('2026-12-25T11:00:00.000Z');
  });
});
