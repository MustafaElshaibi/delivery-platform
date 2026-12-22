import { isRefusal, SECURITY_LOG_LIMITS, SecurityEventLog } from './security-events.js';

const event = { status: 401, code: 'UNAUTHENTICATED', method: 'GET', route: '/api/v1/me' };

describe('SecurityEventLog', () => {
  it('treats 401, 403 and a failed second factor as refusals', () => {
    expect(isRefusal(401, 'UNAUTHENTICATED')).toBe(true);
    expect(isRefusal(403, 'FORBIDDEN')).toBe(true);
    expect(isRefusal(422, 'STEP_UP_FAILED')).toBe(true);
    expect(isRefusal(422, 'MFA_CODE_INVALID')).toBe(true);
    expect(isRefusal(404, 'NOT_FOUND')).toBe(false);
    expect(isRefusal(429, 'RATE_LIMITED')).toBe(false);
  });

  it('bounds an anonymous flood and reports how much it left out', () => {
    let now = 0;
    const log = new SecurityEventLog(() => now);
    const lines = Array.from({ length: 1000 }, () => log.record(event));
    expect(lines.filter(Boolean)).toHaveLength(SECURITY_LOG_LIMITS.anonymous);
    now += 60_001;
    expect(log.record(event)?.suppressed).toBe(1000 - SECURITY_LOG_LIMITS.anonymous);
  });

  it('keeps the budget of a signed-in user apart from anonymous traffic', () => {
    const log = new SecurityEventLog(() => 0);
    for (let i = 0; i < 1000; i += 1) log.record(event);
    const lines = Array.from({ length: 100 }, () =>
      log.record({ ...event, status: 403, userId: 'u1', sessionId: 's1' }),
    );
    expect(lines.filter(Boolean)).toHaveLength(SECURITY_LOG_LIMITS.perUser);
  });
});
