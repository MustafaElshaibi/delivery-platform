import {
  isRefusal,
  SECURITY_LOG_LIMITS,
  SecurityEventLog,
  securityEventOf,
} from './security-events.js';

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
    const lines = Array.from({ length: 1000 }, () => log.record('access_refused', event));
    expect(lines.filter(Boolean)).toHaveLength(SECURITY_LOG_LIMITS.anonymous);
    now += 60_001;
    expect(log.record('access_refused', event)?.suppressed).toBe(
      1000 - SECURITY_LOG_LIMITS.anonymous,
    );
  });

  it('keeps the budget of a signed-in user apart from anonymous traffic', () => {
    const log = new SecurityEventLog(() => 0);
    for (let i = 0; i < 1000; i += 1) log.record('access_refused', event);
    const lines = Array.from({ length: 100 }, () =>
      log.record('access_refused', { ...event, status: 403, userId: 'u1', sessionId: 's1' }),
    );
    expect(lines.filter(Boolean)).toHaveLength(SECURITY_LOG_LIMITS.perUser);
  });

  it('names the event of each refusal and of nothing else', () => {
    const plain = { ownershipRefused: false, signedIn: true };
    expect(securityEventOf(404, 'X', { ...plain, ownershipRefused: true })).toBe('access_refused');
    expect(securityEventOf(404, 'X', plain)).toBe('resource_not_found');
    expect(securityEventOf(404, 'X', { ...plain, signedIn: false })).toBeNull();
    expect(securityEventOf(400, 'VALIDATION_FAILED', plain)).toBe('input_refused');
    expect(securityEventOf(413, 'PAYLOAD_TOO_LARGE', plain)).toBe('input_refused');
    expect(securityEventOf(409, 'X', plain)).toBe('rule_refused');
    expect(securityEventOf(422, 'X', plain)).toBe('rule_refused');
    expect(securityEventOf(422, 'STEP_UP_FAILED', plain)).toBe('access_refused');
    expect(securityEventOf(429, 'RATE_LIMITED', plain)).toBe('limit_reached');
    expect(securityEventOf(500, 'INTERNAL_ERROR', plain)).toBeNull();
    expect(securityEventOf(503, 'SERVICE_UNAVAILABLE', plain)).toBeNull();
  });

  it('does not let other refusals use up the budget of refused access', () => {
    const log = new SecurityEventLog(() => 0);
    const mine = { ...event, userId: 'u1', sessionId: 's1' };
    for (let i = 0; i < 100; i += 1) log.record('input_refused', { ...mine, status: 400 });
    expect(log.record('access_refused', { ...mine, status: 403 })).not.toBeNull();
  });
});
