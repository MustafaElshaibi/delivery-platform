import { Injectable } from '@nestjs/common';
import { AccessTokenService } from '../infrastructure/access-token.service.js';
import type { Principal } from './principal.js';
import { SessionService } from './session.service.js';

/**
 * Authenticates outside the HTTP pipeline (the realtime gateway, T-RT-001) with the same rules
 * as the AuthGuard: a valid access token, then a session that is still usable and an active
 * account. Returns null instead of throwing, so callers decide how to refuse.
 */
@Injectable()
export class PrincipalResolver {
  constructor(
    private readonly tokens: AccessTokenService,
    private readonly sessions: SessionService,
  ) {}

  async fromAccessToken(token: string): Promise<Principal | null> {
    const claims = await this.tokens.verify(token);
    return claims ? this.sessions.resolvePrincipal(claims.userId, claims.sessionId) : null;
  }

  /** Re-checks a session already authenticated (ticket redemption, periodic re-check). */
  fromSession(userId: string, sessionId: string): Promise<Principal | null> {
    return this.sessions.resolvePrincipal(userId, sessionId);
  }
}
