import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { nextStepFor } from '../../src/lib/auth-flow';
import {
  needsRefresh,
  RefreshCoordinator,
  REFRESH_SKEW_MS,
  sealSession,
  type SessionData,
  unsealSession,
} from '../../src/server/session-crypto';

const key = randomBytes(32).toString('base64');
const session: SessionData = {
  v: 1,
  accessToken: 'access.jwt.token',
  refreshToken: 'opaque-refresh-token-value',
  accessExpiresAt: Date.now() + 600_000,
  sessionId: '01a20f28-f385-76e9-b72e-3e39d9014102',
  mfa: 'SATISFIED',
};

describe('sealed session cookie', () => {
  it('round-trips and hides the tokens from the browser', () => {
    const sealed = sealSession(session, key);
    expect(sealed).not.toContain('access.jwt.token');
    expect(sealed).not.toContain('opaque-refresh-token-value');
    expect(unsealSession(sealed, key)).toEqual(session);
  });

  it('rejects tampering, a different key and garbage', () => {
    const sealed = sealSession(session, key);
    const parts = sealed.split('.');
    // Flip one bit of the encrypted body: a real change whatever the random IV and key produced
    // (overwriting the last characters can leave them unchanged, or touch only padding bits).
    const body = Buffer.from(parts[3]!, 'base64url');
    body[0] = body[0]! ^ 0x01;
    parts[3] = body.toString('base64url');
    expect(unsealSession(parts.join('.'), key)).toBeNull();
    expect(unsealSession(sealed, randomBytes(32).toString('base64'))).toBeNull();
    expect(unsealSession('not-a-cookie', key)).toBeNull();
  });

  it('refuses a shortened authentication tag', () => {
    const [version, iv, tag, body] = sealSession(session, key).split('.');
    const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(unsealSession([version, iv, short, body].join('.'), key)).toBeNull();
  });

  it('refreshes shortly before the access token expires', () => {
    const now = Date.now();
    expect(needsRefresh({ ...session, accessExpiresAt: now + REFRESH_SKEW_MS + 5_000 }, now)).toBe(
      false,
    );
    expect(needsRefresh({ ...session, accessExpiresAt: now + REFRESH_SKEW_MS - 1 }, now)).toBe(
      true,
    );
  });
});

describe('RefreshCoordinator', () => {
  it('runs one refresh per token even when requests arrive in parallel', async () => {
    const coordinator = new RefreshCoordinator<string>();
    let calls = 0;
    const refresh = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return 'new-tokens';
    };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => coordinator.run('same-token', refresh)),
    );
    expect(calls).toBe(1);
    expect(results).toEqual(Array(5).fill('new-tokens'));
    // A request that arrives just after, still carrying the old cookie, gets the same result.
    expect(await coordinator.run('same-token', refresh)).toBe('new-tokens');
    expect(calls).toBe(1);
  });

  it('refreshes different tokens independently', async () => {
    const coordinator = new RefreshCoordinator<string>();
    const a = await coordinator.run('a', async () => 'A');
    const b = await coordinator.run('b', async () => 'B');
    expect([a, b]).toEqual(['A', 'B']);
  });
});

describe('MFA routing', () => {
  it('sends accounts to enrolment or verification before the portal', () => {
    expect(nextStepFor('ENROLLMENT_REQUIRED')).toBe('/mfa/setup');
    expect(nextStepFor('PENDING_VERIFICATION')).toBe('/mfa/verify');
    expect(nextStepFor('SATISFIED')).toBe('/');
  });
});
