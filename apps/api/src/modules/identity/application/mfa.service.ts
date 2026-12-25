import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { lockMinutesAfter } from '../domain/client-policy.js';
import {
  constantTimeEqualHex,
  decryptSecret,
  encryptSecret,
  hmacCode,
  keyRing,
} from '../infrastructure/security-crypto.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { PasswordAttempts } from './password-attempts.service.js';
import type { Principal, RequestContext } from './principal.js';
import { SecondFactorPolicy } from './second-factor.js';
import { SecurityNotices } from './security-notices.js';
import { SessionService } from './session.service.js';

const PERIOD_SECONDS = 30;
const RECOVERY_CODE_COUNT = 10;
/** Wrong MFA codes allowed per session before the session is revoked. */
export const MFA_MAX_FAILED_ATTEMPTS = 5;

/** 112 random bits each (ASVS 11.5.1, D-117), in seven groups of four for reading and typing. */
const newRecoveryCodes = () =>
  Array.from({ length: RECOVERY_CODE_COUNT }, () =>
    randomBytes(14).toString('hex').match(/.{4}/g)!.join('-'),
  );

const invalidCode = () =>
  new DomainError('RULE_VIOLATION', 'MFA_CODE_INVALID', 'The authentication code is not valid.');

/**
 * TOTP (RFC 6238) MFA with one-time recovery codes (D-002: required for platform staff before
 * the pilot, enforced when ADMIN_MFA_REQUIRED=true).
 * - Secrets are AES-256-GCM encrypted at rest (MFA_ENCRYPTION_KEY; previous keys only read).
 * - Codes cannot be replayed: the last accepted time step is stored per user.
 * - Recovery codes are single use and shown once. Each is stored as Argon2id (own salt) over its
 *   keyed HMAC, so a copy of the database alone does not allow guessing them (ASVS 6.5.2).
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attempts: PasswordAttempts,
    private readonly sessions: SessionService,
    private readonly audit: AuditLogService,
    private readonly policy: SecondFactorPolicy,
    private readonly notices: SecurityNotices,
    private readonly hasher: PasswordHasher,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async beginEnrollment(principal: Principal): Promise<{ otpauthUri: string; secret: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    if (user.mfaEnabledAt) {
      throw new DomainError('CONFLICT', 'MFA_ALREADY_ENABLED', 'MFA is already enabled.');
    }
    const secret = new OTPAuth.Secret({ size: 20 });
    await this.prisma.user.update({
      where: { id: user.id },
      data: { mfaSecretEnc: encryptSecret(keyRing(this.env, 'mfa'), secret.base32) },
    });
    return {
      otpauthUri: this.totp(secret.base32, user.email ?? user.phone ?? user.id).toString(),
      secret: secret.base32,
    };
  }

  /** Confirms enrollment with a first code; returns the recovery codes (shown only once). */
  async activate(
    principal: Principal,
    code: string,
    context: RequestContext,
    endOtherSessions = false,
  ): Promise<{ recoveryCodes: string[] }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    if (user.mfaEnabledAt) {
      throw new DomainError('CONFLICT', 'MFA_ALREADY_ENABLED', 'MFA is already enabled.');
    }
    if (!user.mfaSecretEnc) {
      throw new DomainError('RULE_VIOLATION', 'MFA_NOT_ENROLLING', 'Start MFA enrollment first.');
    }
    const step = this.matchStep(user.mfaSecretEnc, user.id, code);
    if (step === null) throw invalidCode();

    const recoveryCodes = newRecoveryCodes();
    const hashes = await this.hashRecoveryCodes(user.id, recoveryCodes);
    await this.prisma.$transaction(async (tx) => {
      const enabled = await tx.user.updateMany({
        where: { id: user.id, mfaEnabledAt: null },
        data: { mfaEnabledAt: new Date(), mfaLastUsedStep: BigInt(step) },
      });
      if (enabled.count !== 1) {
        throw new DomainError('CONFLICT', 'MFA_ALREADY_ENABLED', 'MFA is already enabled.');
      }
      await this.storeRecoveryCodes(tx, user.id, hashes);
      await this.notices.secondFactorAdded(tx, user);
      await tx.userSession.update({
        where: { id: principal.sessionId },
        data: { mfaVerifiedAt: new Date(), recentAuthAt: new Date() },
      });
      // A proof made with an earlier factor says nothing about this one.
      await tx.userSession.updateMany({
        where: { userId: user.id, id: { not: principal.sessionId } },
        data: { mfaVerifiedAt: null, recentAuthAt: null },
      });
      if (endOtherSessions) {
        await this.sessions.revokeAllForUser(
          tx,
          user.id,
          'MFA_ENABLED',
          { userId: user.id, context },
          principal.sessionId,
        );
      }
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: user.id,
          action: 'auth.mfa_enabled',
          resourceType: 'user',
          resourceId: user.id,
          requestId: context.requestId ?? null,
        },
        tx,
      );
    });
    return { recoveryCodes };
  }

  /** Completes the MFA step of a session with a TOTP code or a recovery code. */
  async verifySession(
    principal: Principal,
    input: { code?: string; recoveryCode?: string },
    context: RequestContext,
  ): Promise<void> {
    if (principal.mfa !== 'PENDING_VERIFICATION') {
      throw new DomainError(
        'CONFLICT',
        'MFA_NOT_PENDING',
        'This session does not need MFA verification.',
      );
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    const method = await this.acceptSecondFactor(user, input);

    if (!method) {
      await this.recordFailure(principal, context);
      throw invalidCode();
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.userSession.update({
        where: { id: principal.sessionId },
        data: { mfaVerifiedAt: new Date(), recentAuthAt: new Date(), mfaFailedAttempts: 0 },
      });
      // Login is now complete: clear the account failure counter (see AuthService.login).
      await tx.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: user.id,
          action: method === 'totp' ? 'auth.mfa_verified' : 'auth.mfa_recovery_code_used',
          resourceType: 'user_session',
          resourceId: principal.sessionId,
          requestId: context.requestId ?? null,
        },
        tx,
      );
    });
  }

  /**
   * Proves identity again for sensitive actions (T-AUTH-018): a new TOTP or recovery code, or the
   * password for an account without MFA. Failures count like failed MFA codes.
   */
  async stepUp(
    principal: Principal,
    input: { code?: string; recoveryCode?: string; password?: string },
    context: RequestContext,
  ): Promise<void> {
    // A session that still has to enrol proves itself with the password, then enrols.
    if (principal.mfa === 'PENDING_VERIFICATION') {
      throw new DomainError('CONFLICT', 'MFA_NOT_SATISFIED', 'Complete sign-in first.');
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    const locked = user.lockedUntil !== null && user.lockedUntil.getTime() > Date.now();
    let method: 'totp' | 'recovery_code' | 'password' | null = null;
    // Set when the password check already counted this failure against the account.
    let counted = false;
    if (!locked) {
      if (user.mfaEnabledAt) {
        method = await this.acceptSecondFactor(user, input);
      } else if (input.password && user.passwordHash) {
        const outcome = await this.attempts.check(user, input.password, context, {
          audit: false,
        });
        if (outcome === 'OK') method = 'password';
        counted = outcome === 'WRONG';
      }
    }
    if (!method) {
      await this.recordFailure(principal, context, counted);
      throw new DomainError('RULE_VIOLATION', 'STEP_UP_FAILED', 'That did not match.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.userSession.update({
        where: { id: principal.sessionId },
        data: { recentAuthAt: new Date(), mfaFailedAttempts: 0 },
      });
      await tx.user.update({ where: { id: user.id }, data: { failedLoginCount: 0 } });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: user.id,
          action: 'auth.step_up',
          resourceType: 'user_session',
          resourceId: principal.sessionId,
          requestId: context.requestId ?? null,
          metadata: { method },
        },
        tx,
      );
    });
  }

  /** Replaces the recovery codes; the old ones stop working (needs recent authentication). */
  async regenerateRecoveryCodes(
    principal: Principal,
    context: RequestContext,
  ): Promise<{ recoveryCodes: string[] }> {
    const recoveryCodes = newRecoveryCodes();
    const hashes = await this.hashRecoveryCodes(principal.userId, recoveryCodes);
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.lockAccount(tx, principal.userId);
      await this.assertEnabled(tx, principal.userId);
      await this.storeRecoveryCodes(tx, principal.userId, hashes);
      await this.notices.recoveryCodesReplaced(tx, principal.userId);
      await this.record(tx, principal, 'auth.mfa_recovery_codes_replaced', context);
    });
    return { recoveryCodes };
  }

  /**
   * Turns the second factor off, for those who are not required to have one (D-061a). Every other
   * session ends: one that is still waiting for a code must not become a full session.
   */
  async disable(principal: Principal, context: RequestContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.lockAccount(tx, principal.userId);
      await this.assertEnabled(tx, principal.userId);
      const roles = await this.sessions.heldRoles(tx, principal.userId);
      if (await this.policy.requiredFor(principal.userId, roles, tx)) {
        throw new DomainError(
          'RULE_VIOLATION',
          'MFA_CANNOT_BE_DISABLED',
          'This account must keep multi-factor authentication.',
        );
      }
      await this.remove(tx, principal.userId);
      await this.notices.secondFactorTurnedOff(
        tx,
        await tx.user.findUniqueOrThrow({
          where: { id: principal.userId },
          select: { id: true, email: true, phone: true },
        }),
      );
      await this.sessions.revokeAllForUser(
        tx,
        principal.userId,
        'MFA_DISABLED',
        { userId: principal.userId, context },
        principal.sessionId,
      );
      await this.record(tx, principal, 'auth.mfa_disabled', context);
    });
  }

  /** Deletes the factor and its recovery codes; no session keeps an earlier proof. */
  async remove(tx: TransactionClient, userId: string): Promise<void> {
    await tx.user.update({
      where: { id: userId },
      data: { mfaEnabledAt: null, mfaSecretEnc: null, mfaLastUsedStep: null },
    });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.userSession.updateMany({
      where: { userId },
      data: { mfaVerifiedAt: null, recentAuthAt: null },
    });
  }

  private async assertEnabled(tx: TransactionClient, userId: string): Promise<void> {
    const { mfaEnabledAt } = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { mfaEnabledAt: true },
    });
    if (!mfaEnabledAt) {
      throw new DomainError('CONFLICT', 'MFA_NOT_ENABLED', 'MFA is not enabled.');
    }
  }

  /** Hashing is slow on purpose, so it happens before the transaction that stores the result. */
  private hashRecoveryCodes(userId: string, codes: string[]): Promise<string[]> {
    return Promise.all(codes.map((c) => this.hasher.hash(this.recoveryHmac(userId, c))));
  }

  private async storeRecoveryCodes(tx: TransactionClient, userId: string, hashes: string[]) {
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId, codeHash })),
    });
  }

  /** Marks the matching unused code as used. Of two requests with one code, one wins. */
  private async useRecoveryCode(userId: string, code: string): Promise<boolean> {
    const hmac = this.recoveryHmac(userId, code);
    const unused = await this.prisma.mfaRecoveryCode.findMany({
      where: { userId, usedAt: null },
      select: { id: true, codeHash: true },
    });
    for (const row of unused) {
      // Codes issued before Argon2id are the bare HMAC and stay usable until replaced.
      const matches = row.codeHash.startsWith('$argon2')
        ? await this.hasher.verify(row.codeHash, hmac)
        : constantTimeEqualHex(row.codeHash, hmac);
      if (!matches) continue;
      const used = await this.prisma.mfaRecoveryCode.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      return used.count === 1;
    }
    return false;
  }

  private record(
    tx: TransactionClient,
    principal: Principal,
    action: string,
    context: RequestContext,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: principal.userId,
        action,
        resourceType: 'user',
        resourceId: principal.userId,
        requestId: context.requestId ?? null,
      },
      tx,
    );
  }

  /** Accepts a TOTP code (once per time step) or an unused recovery code. */
  private async acceptSecondFactor(
    user: { id: string; mfaSecretEnc: string | null },
    input: { code?: string; recoveryCode?: string },
  ): Promise<'totp' | 'recovery_code' | null> {
    if (input.code && user.mfaSecretEnc) {
      const step = this.matchStep(user.mfaSecretEnc, user.id, input.code);
      if (step === null) return null;
      // Replay protection: the same (or an older) time step cannot be used twice.
      const accepted = await this.prisma.$executeRaw`
        UPDATE users SET mfa_last_used_step = ${BigInt(step)}
         WHERE id = ${user.id}::uuid
           AND (mfa_last_used_step IS NULL OR mfa_last_used_step < ${BigInt(step)})`;
      return accepted === 1 ? 'totp' : null;
    }
    if (!input.recoveryCode) return null;
    return (await this.useRecoveryCode(user.id, input.recoveryCode)) ? 'recovery_code' : null;
  }

  /**
   * A wrong second factor counts against the ACCOUNT, not only the session: logging in again
   * must not reset the budget. Uses the same progressive lockout as password failures; when the
   * account locks, every session still waiting for MFA is revoked. The per-session cap remains.
   */
  private async recordFailure(
    principal: Principal,
    context: RequestContext,
    accountCounted = false,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.userSession.update({
        where: { id: principal.sessionId },
        data: { mfaFailedAttempts: { increment: 1 } },
        select: { mfaFailedAttempts: true },
      });
      const { failedLoginCount } = await tx.user.update({
        where: { id: principal.userId },
        data: { failedLoginCount: { increment: accountCounted ? 0 : 1 } },
        select: { failedLoginCount: true },
      });
      const lockMinutes = lockMinutesAfter(failedLoginCount);
      if (lockMinutes > 0) {
        await tx.user.update({
          where: { id: principal.userId },
          data: { lockedUntil: new Date(Date.now() + lockMinutes * 60_000) },
        });
        const pending = await tx.userSession.findMany({
          where: { userId: principal.userId, revokedAt: null, mfaVerifiedAt: null },
          select: { id: true },
        });
        for (const { id } of pending) {
          await this.sessions.revoke(id, 'MFA_TOO_MANY_FAILURES', { userId: null, context }, tx);
        }
      } else if (session.mfaFailedAttempts >= MFA_MAX_FAILED_ATTEMPTS) {
        await this.sessions.revoke(
          principal.sessionId,
          'MFA_TOO_MANY_FAILURES',
          { userId: null, context },
          tx,
        );
      }
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: lockMinutes > 0 ? 'auth.account_locked' : 'auth.mfa_failed',
          resourceType: 'user',
          resourceId: principal.userId,
          requestId: context.requestId ?? null,
          metadata: { failedLoginCount, lockMinutes },
        },
        tx,
      );
    });
  }

  /** Returns the matching time step (±1 window for clock drift), or null. */
  private matchStep(secretEnc: string, label: string, code: string): number | null {
    const secret = decryptSecret(keyRing(this.env, 'mfa'), secretEnc);
    const delta = this.totp(secret, label).validate({ token: code, window: 1 });
    return delta === null ? null : Math.floor(Date.now() / 1000 / PERIOD_SECONDS) + delta;
  }

  private totp(secretBase32: string, label: string): OTPAuth.TOTP {
    return new OTPAuth.TOTP({
      issuer: 'Delivery Platform',
      label,
      algorithm: 'SHA1',
      digits: 6,
      period: PERIOD_SECONDS,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });
  }

  private recoveryHmac(userId: string, code: string): string {
    return hmacCode(this.env.OTP_HMAC_SECRET, `mfa-recovery:${userId}`, code.trim().toLowerCase());
  }
}
