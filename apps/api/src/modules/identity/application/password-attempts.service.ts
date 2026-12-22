import { Injectable } from '@nestjs/common';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { lockMinutesAfter, LOGIN_FAILURES_BEFORE_LOCK } from '../domain/client-policy.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import type { RequestContext } from './principal.js';

export type PasswordOutcome = 'OK' | 'WRONG' | 'LOCKED';

/**
 * Every check of an existing account's password, under one progressive lockout (ASVS 6.3.1):
 * sign-in, invitation acceptance and the current password of a signed-in account. The attempt is
 * counted before the password is verified, so parallel guesses cannot all pass the lock check; a
 * right password gives the attempt back. The counter is not cleared here: only a completed
 * sign-in (or a reset) does that. Sessions stay.
 */
@Injectable()
export class PasswordAttempts {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * `audit: false` when the caller records the failure itself (step-up); `via` marks failures
   * that were not a sign-in.
   */
  async check(
    user: { id: string; passwordHash: string },
    password: string,
    context: RequestContext,
    options: { audit?: boolean; via?: 'current_password' } = {},
  ): Promise<PasswordOutcome> {
    const attempt = await this.prisma.$transaction((tx) => this.reserve(tx, user.id));
    if (attempt === null) {
      await this.hasher.verifyAgainstDummy(password);
      return 'LOCKED';
    }
    if (await this.hasher.verify(user.passwordHash, password)) {
      await this.prisma.$transaction((tx) => this.release(tx, user.id, attempt));
      return 'OK';
    }
    if (options.audit ?? true) {
      const lockMinutes = lockMinutesAfter(attempt);
      await this.audit.record({
        actorType: 'SYSTEM',
        action: lockMinutes > 0 ? 'auth.account_locked' : 'auth.login_failed',
        resourceType: 'user',
        resourceId: user.id,
        requestId: context.requestId ?? null,
        metadata: {
          failedLoginCount: attempt,
          lockMinutes,
          ...(options.via ? { via: options.via } : {}),
        },
      });
    }
    return 'WRONG';
  }

  /** Counts one attempt and locks as a failure would; null when the account is locked. */
  private async reserve(tx: TransactionClient, userId: string): Promise<number | null> {
    // The row stays locked until commit, and a waiting update re-reads `lockedUntil`.
    const [row] = await tx.user.updateManyAndReturn({
      where: { id: userId, OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    if (!row) return null;
    const lockMinutes = lockMinutesAfter(row.failedLoginCount);
    if (lockMinutes > 0) {
      await tx.user.update({
        where: { id: userId },
        data: { lockedUntil: new Date(Date.now() + lockMinutes * 60_000) },
      });
    }
    return row.failedLoginCount;
  }

  private async release(tx: TransactionClient, userId: string, attempt: number): Promise<void> {
    const { failedLoginCount } = await tx.user.update({
      where: { id: userId },
      data: { failedLoginCount: { increment: 0 } },
      select: { failedLoginCount: true },
    });
    const count = Math.max(failedLoginCount - 1, 0);
    // The lock goes only if it was this attempt's own, or the count no longer warrants one.
    const ownLock = failedLoginCount === attempt || count < LOGIN_FAILURES_BEFORE_LOCK;
    await tx.user.update({
      where: { id: userId },
      data: { failedLoginCount: count, ...(ownLock ? { lockedUntil: null } : {}) },
    });
  }
}
