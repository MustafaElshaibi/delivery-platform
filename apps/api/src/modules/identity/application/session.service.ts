import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { type ClientTypeValue, mayUseClient } from '../domain/client-policy.js';
import { permissionsForSession, type Role } from '../domain/permissions.js';
import { AccessTokenService } from '../infrastructure/access-token.service.js';
import { generateOpaqueToken, sha256 } from '../infrastructure/security-crypto.js';
import type { MfaState, Principal, RequestContext } from './principal.js';
import { SecondFactorPolicy } from './second-factor.js';

export interface IssuedTokens {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  sessionId: string;
  mfa: MfaState;
}

interface SessionRow {
  id: string;
  userId: string;
  clientType: ClientTypeValue;
  revokedAt: Date | null;
  absoluteExpiresAt: Date;
  lastRefreshedAt: Date;
  idleTimeoutSeconds: number;
  mfaVerifiedAt: Date | null;
  recentAuthAt: Date | null;
  user: { status: string; mfaEnabledAt: Date | null; roles: { role: Role }[] };
}

const invalidRefresh = () =>
  new DomainError('UNAUTHENTICATED', 'INVALID_REFRESH_TOKEN', 'The refresh token is not valid.');

/**
 * Sessions = refresh-token families (ADR-0006).
 * - Refresh tokens are opaque, stored as SHA-256, rotated on every use (conditional update).
 * - Presenting an already-used token revokes the whole session (theft detection).
 * - Absolute and idle expiry per client type (D-002c, configurable).
 * - Taking a role away ends the sessions of every application it opened (`revokeUnusable`), and
 *   neither login nor refresh gives the account one back.
 * - Every API request re-checks session + user status + roles in PostgreSQL: revocation,
 *   suspension and role changes take effect on the next request (zero cache staleness).
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: AccessTokenService,
    private readonly audit: AuditLogService,
    private readonly outbox: OutboxWriter,
    private readonly secondFactor: SecondFactorPolicy,
    private readonly logger: PinoLogger,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Creates a session + first refresh token inside the caller's transaction. */
  async issue(
    tx: TransactionClient,
    userId: string,
    clientType: ClientTypeValue,
    mfa: MfaState,
    context: RequestContext,
  ): Promise<IssuedTokens> {
    const policy = this.lifetimes(clientType);
    const session = await tx.userSession.create({
      data: {
        userId,
        clientType,
        // A fresh password login is a proof; with MFA the code is (set when verified). An
        // account that still has to enrol has nothing but the password (D-061b).
        recentAuthAt: mfa === 'PENDING_VERIFICATION' ? null : new Date(),
        absoluteExpiresAt: new Date(Date.now() + policy.absoluteMinutes * 60_000),
        idleTimeoutSeconds: policy.idleMinutes * 60,
        userAgent: context.userAgent?.slice(0, 256) ?? null,
      },
      select: { id: true },
    });
    const refreshToken = generateOpaqueToken();
    await tx.refreshToken.create({
      data: { sessionId: session.id, tokenHash: sha256(refreshToken) },
    });
    return {
      accessToken: await this.tokens.sign({ userId, sessionId: session.id }),
      accessTokenExpiresIn: this.tokens.ttlSeconds,
      refreshToken,
      sessionId: session.id,
      mfa,
    };
  }

  /** Rotates a refresh token. Reuse of a consumed token revokes the session family. */
  async refresh(refreshToken: string, context: RequestContext): Promise<IssuedTokens> {
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { session: { include: { user: { include: { roles: true } } } } },
    });
    if (!token) {
      throw invalidRefresh();
    }
    const session = token.session as unknown as SessionRow;
    if (!this.isSessionUsable(session)) {
      throw new DomainError('UNAUTHENTICATED', 'SESSION_EXPIRED', 'The session has expired.');
    }
    // A role taken away without ending this session still ends what the session can renew.
    const held = session.user.roles.map((r) => r.role);
    if (!mayUseClient(session.clientType, held)) {
      throw new DomainError('UNAUTHENTICATED', 'SESSION_EXPIRED', 'The session has expired.');
    }

    // Claim and replacement commit together: a failure in between never burns the token.
    // Concurrent refreshes with the same token serialize on the row lock; the loser sees
    // used_at set and is treated as reuse.
    const outcome = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: { id: token.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        return null;
      }
      const next = generateOpaqueToken();
      await tx.refreshToken.create({ data: { sessionId: session.id, tokenHash: sha256(next) } });
      await tx.userSession.update({
        where: { id: session.id },
        data: { lastRefreshedAt: new Date() },
      });
      return {
        accessToken: await this.tokens.sign({ userId: session.userId, sessionId: session.id }),
        accessTokenExpiresIn: this.tokens.ttlSeconds,
        refreshToken: next,
        sessionId: session.id,
        mfa: await this.mfaState(session, tx),
      };
    });
    if (!outcome) {
      await this.revokeFamilyForReuse(session, context);
      throw invalidRefresh();
    }
    // A log line, not an audit row: it happens every few minutes for every signed-in client.
    this.logger.info(
      {
        securityEvent: 'authentication',
        factor: 'refresh_token',
        userId: session.userId,
        sessionId: session.id,
        clientType: session.clientType,
        requestId: context.requestId,
      },
      'Session refreshed',
    );
    return outcome;
  }

  /**
   * On sign-in, inside its transaction: ends the session whose refresh token the client still
   * holds, only if that token is current and the session is live, of this account and of this
   * application (ASVS 7.2.4). Anything else is ignored.
   */
  async revokeReplaced(
    tx: TransactionClient,
    refreshToken: string,
    userId: string,
    clientType: ClientTypeValue,
    context: RequestContext,
  ): Promise<void> {
    const token = await tx.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { session: { include: { user: { include: { roles: true } } } } },
    });
    if (!token || token.usedAt) return;
    const session = token.session as unknown as SessionRow;
    if (session.userId !== userId || session.clientType !== clientType) return;
    if (!this.isSessionUsable(session)) return;
    await this.revoke(session.id, 'REPLACED_BY_SIGN_IN', { userId, context }, tx);
  }

  /** Builds the principal for an access token, or null if the session is no longer valid. */
  async resolvePrincipal(userId: string, sessionId: string): Promise<Principal | null> {
    const session = (await this.prisma.userSession.findUnique({
      where: { id: sessionId },
      include: { user: { include: { roles: true } } },
    })) as unknown as SessionRow | null;
    if (!session || session.userId !== userId || !this.isSessionUsable(session)) {
      return null;
    }
    const roles = session.user.roles.map((r) => r.role);
    return {
      userId,
      sessionId,
      clientType: session.clientType,
      roles,
      // DC-002: limited to what the session's application may do.
      permissions: permissionsForSession(roles, session.clientType),
      mfa: await this.mfaState(session, this.prisma),
      mfaVerified: session.user.mfaEnabledAt !== null && session.mfaVerifiedAt !== null,
      recentAuth:
        session.recentAuthAt !== null &&
        Date.now() - session.recentAuthAt.getTime() < this.env.STEP_UP_MAX_AGE_MINUTES * 60_000,
      stepUpMethod: session.user.mfaEnabledAt ? 'totp' : 'password',
    };
  }

  /** Revokes one session (idempotent). Returns whether it was active. */
  async revoke(
    sessionId: string,
    reason: string,
    actor: { userId: string | null; context: RequestContext },
    tx?: TransactionClient,
  ): Promise<boolean> {
    const run = async (client: TransactionClient) => {
      const result = await client.userSession.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: reason },
      });
      if (result.count === 1) {
        const session = await client.userSession.findUniqueOrThrow({ where: { id: sessionId } });
        await this.afterRevocation(client, session.userId, [sessionId], reason, actor);
      }
      return result.count === 1;
    };
    return tx ? run(tx) : this.prisma.$transaction(run);
  }

  /** Revokes all (or all other) active sessions of a user inside the caller's transaction. */
  async revokeAllForUser(
    tx: TransactionClient,
    userId: string,
    reason: string,
    actor: { userId: string | null; context: RequestContext },
    exceptSessionId?: string,
  ): Promise<number> {
    const active = await tx.userSession.findMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      select: { id: true },
    });
    return this.revokeListed(
      tx,
      userId,
      active.map((s) => s.id),
      reason,
      actor,
    );
  }

  /**
   * After a role was taken away, inside the same transaction: ends the sessions of every
   * application the account may no longer use. Sessions it still has a role for stay.
   */
  async revokeUnusable(
    tx: TransactionClient,
    userId: string,
    reason: string,
    actor: { userId: string | null; context: RequestContext },
  ): Promise<number> {
    const held = await this.heldRoles(tx, userId);
    const live = await tx.userSession.findMany({
      where: { userId, revokedAt: null },
      select: { id: true, clientType: true },
    });
    const ids = live.filter((s) => !mayUseClient(s.clientType, held)).map((s) => s.id);
    return this.revokeListed(tx, userId, ids, reason, actor);
  }

  /**
   * Serialises a change of roles with a sign-in of the same account, so that a login which read
   * the roles before the change cannot leave a session behind it. Lock first, then read.
   */
  async lockAccount(tx: TransactionClient, userId: string): Promise<void> {
    // NO KEY UPDATE: rows that only reference the user (audit, orders) are not held up.
    await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
  }

  async heldRoles(tx: TransactionClient, userId: string): Promise<Role[]> {
    const grants = await tx.userRoleGrant.findMany({ where: { userId }, select: { role: true } });
    return grants.map((g) => g.role as Role);
  }

  private async revokeListed(
    tx: TransactionClient,
    userId: string,
    ids: string[],
    reason: string,
    actor: { userId: string | null; context: RequestContext },
  ): Promise<number> {
    if (ids.length === 0) return 0;
    await tx.userSession.updateMany({
      where: { id: { in: ids }, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    await this.afterRevocation(tx, userId, ids, reason, actor);
    return ids.length;
  }

  /** The MFA state of one session, read from the database on every call. */
  async mfaState(
    session: Pick<SessionRow, 'userId' | 'clientType' | 'mfaVerifiedAt' | 'user'>,
    db: TransactionClient,
  ): Promise<MfaState> {
    if (session.user.mfaEnabledAt) {
      return session.mfaVerifiedAt ? 'SATISFIED' : 'PENDING_VERIFICATION';
    }
    const roles = session.user.roles.map((r) => r.role);
    if (this.secondFactor.requiredForStaff(roles)) return 'ENROLLMENT_REQUIRED';
    // Owners are asked to enrol in the merchant console only; elsewhere they are customers or
    // couriers, and owner rights are refused where they are used (MembershipAccess).
    return session.clientType === 'MERCHANT_WEB' &&
      (await this.secondFactor.requiredForOwner(session.userId, db))
      ? 'ENROLLMENT_REQUIRED'
      : 'SATISFIED';
  }

  private isSessionUsable(session: SessionRow): boolean {
    const now = Date.now();
    return (
      session.revokedAt === null &&
      session.user.status === 'ACTIVE' &&
      session.absoluteExpiresAt.getTime() > now &&
      session.lastRefreshedAt.getTime() + session.idleTimeoutSeconds * 1000 > now
    );
  }

  private async revokeFamilyForReuse(session: SessionRow, context: RequestContext) {
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.userSession.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'REFRESH_TOKEN_REUSE' },
      });
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: 'auth.refresh_token_reuse_detected',
          resourceType: 'user_session',
          resourceId: session.id,
          requestId: context.requestId ?? null,
          metadata: { userId: session.userId, sessionWasActive: result.count === 1 },
        },
        tx,
      );
      if (result.count === 1) {
        await this.outbox.append(tx, {
          eventType: 'identity.sessions_revoked',
          aggregateType: 'user',
          aggregateId: session.userId,
          payload: { userId: session.userId, sessionIds: [session.id] },
        });
      }
    });
  }

  private async afterRevocation(
    tx: TransactionClient,
    userId: string,
    sessionIds: string[],
    reason: string,
    actor: { userId: string | null; context: RequestContext },
  ) {
    await this.audit.record(
      {
        actorType: actor.userId ? 'USER' : 'SYSTEM',
        actorId: actor.userId,
        action: 'auth.sessions_revoked',
        resourceType: 'user',
        resourceId: userId,
        requestId: actor.context.requestId ?? null,
        metadata: { reason, count: sessionIds.length },
      },
      tx,
    );
    // Consumed by realtime (Phase 5) to disconnect sockets of these sessions.
    await this.outbox.append(tx, {
      eventType: 'identity.sessions_revoked',
      aggregateType: 'user',
      aggregateId: userId,
      payload: { userId, sessionIds },
    });
  }

  private lifetimes(client: ClientTypeValue): { absoluteMinutes: number; idleMinutes: number } {
    const e = this.env;
    switch (client) {
      case 'CUSTOMER_APP':
        return {
          absoluteMinutes: e.SESSION_MOBILE_ABSOLUTE_MINUTES,
          idleMinutes: e.SESSION_MOBILE_IDLE_MINUTES,
        };
      case 'COURIER_APP':
        return {
          absoluteMinutes: e.SESSION_COURIER_MOBILE_ABSOLUTE_MINUTES,
          idleMinutes: e.SESSION_COURIER_MOBILE_IDLE_MINUTES,
        };
      case 'MERCHANT_WEB':
        return {
          absoluteMinutes: e.SESSION_MERCHANT_WEB_ABSOLUTE_MINUTES,
          idleMinutes: e.SESSION_MERCHANT_WEB_IDLE_MINUTES,
        };
      case 'ADMIN_WEB':
        return {
          absoluteMinutes: e.SESSION_ADMIN_WEB_ABSOLUTE_MINUTES,
          idleMinutes: e.SESSION_ADMIN_WEB_IDLE_MINUTES,
        };
    }
  }
}
