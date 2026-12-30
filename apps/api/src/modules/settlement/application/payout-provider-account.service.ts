import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../../common/errors/domain-error.js';
import { keyRing } from '../../../common/security/key-rings.js';
import { decryptSecret, encryptSecret, type KeyRing } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { reportUnreadableSecret } from '../../../platform/observability/secret-metrics.js';
import type { ConfiguredPayoutProvider } from './payout-provider.token.js';
import { PAYOUT_PROVIDER } from './payout-provider.token.js';
import type { Actor } from './settlement-actor.js';

/** The longest time a replaced secret may still be accepted (also a database CHECK). */
export const MAX_SECRET_OVERLAP_HOURS = 168;
export const WEBHOOK_SECRET_PATTERN = /^[\x21-\x7e]{16,256}$/;

export interface PayoutProviderAccountView {
  providerKey: string;
  /** This server runs the provider's adapter: only then can its secret be changed. */
  configured: boolean;
  /** Where the current webhook secret comes from. */
  secretSource: 'ACCOUNT' | 'ENVIRONMENT';
  /** 0 while no secret is stored; send it back to change one. */
  version: number;
  rotatedAt: string | null;
  /** Until when the replaced secret is still accepted; null when it is not. */
  previousSecretValidUntil: string | null;
}

const fail = (code: string, message: string) => new DomainError('INVALID_INPUT', code, message);

/**
 * A payout provider's webhook secret (the payment registry pattern, ADR-0033): encrypted with the
 * communication-credentials key, write-only and audited. Until one is stored, the environment's
 * PAYOUT_WEBHOOK_SECRET signs, as before. A rotation keeps the replaced secret for a bounded
 * overlap; a secret replaced earlier stops at once.
 */
@Injectable()
export class PayoutProviderAccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly logger: PinoLogger,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Optional() @Inject(PAYOUT_PROVIDER) private readonly provider: ConfiguredPayoutProvider = null,
  ) {
    this.logger.setContext(PayoutProviderAccountService.name);
  }

  async overview(
    now: Date = new Date(),
  ): Promise<{ canStoreCredentials: boolean; providers: PayoutProviderAccountView[] }> {
    const rows = await this.prisma.payoutProviderAccount.findMany({
      select: {
        providerKey: true,
        version: true,
        rotatedAt: true,
        previousSecretExpiresAt: true,
      },
    });
    const keys = new Set(rows.map((r) => r.providerKey));
    if (this.provider) keys.add(this.provider.key);
    return {
      canStoreCredentials: Boolean(keyRing(this.env, 'communication-credentials')),
      providers: [...keys].sort().map((providerKey) => {
        const row = rows.find((r) => r.providerKey === providerKey);
        const until = row?.previousSecretExpiresAt;
        return {
          providerKey,
          configured: this.provider?.key === providerKey,
          secretSource: row ? 'ACCOUNT' : 'ENVIRONMENT',
          version: row?.version ?? 0,
          rotatedAt: row?.rotatedAt.toISOString() ?? null,
          previousSecretValidUntil: until && until > now ? until.toISOString() : null,
        };
      }),
    };
  }

  /**
   * The secrets a webhook of this provider may be signed with now, current first. Once a secret is
   * stored the environment's is not used again; a stored value that cannot be read is left out,
   * never replaced by the environment's.
   */
  async webhookSecrets(providerKey: string, now: Date): Promise<string[]> {
    const row = await this.prisma.payoutProviderAccount.findUnique({ where: { providerKey } });
    if (!row) {
      const fromEnvironment = this.environmentSecret(providerKey);
      return fromEnvironment ? [fromEnvironment] : [];
    }
    const sealed = [row.encryptedWebhookSecret];
    if (row.previousSecretExpiresAt && row.previousSecretExpiresAt > now) {
      sealed.push(row.encryptedPreviousWebhookSecret!);
    }
    const ring = keyRing(this.env, 'communication-credentials');
    const location = { rowId: row.id, provider: providerKey };
    return sealed.flatMap((value) => {
      if (!ring) {
        reportUnreadableSecret(this.logger, 'communication-credentials', location);
        return [];
      }
      try {
        return [decryptSecret(ring, value)];
      } catch (error) {
        reportUnreadableSecret(this.logger, 'communication-credentials', location, error);
        return [];
      }
    });
  }

  async rotate(
    actor: Actor,
    providerKey: string,
    input: { webhookSigningSecret: string; overlapHours: number; expectedVersion: number },
    now: Date = new Date(),
  ) {
    this.assertConfigured(providerKey);
    const ring = this.writingRing();
    const { webhookSigningSecret: secret, overlapHours } = input;
    if (!WEBHOOK_SECRET_PATTERN.test(secret)) {
      throw fail('INVALID_CREDENTIALS', '16 to 256 printable characters without spaces.');
    }
    if (
      !Number.isInteger(overlapHours) ||
      overlapHours < 0 ||
      overlapHours > MAX_SECRET_OVERLAP_HOURS
    ) {
      throw fail('PAYOUT_SECRET_OVERLAP_INVALID', `0 to ${MAX_SECRET_OVERLAP_HOURS} hours.`);
    }
    await this.prisma.$transaction(async (tx) => {
      const row = await this.locked(tx, providerKey, input.expectedVersion);
      const fromEnvironment = row ? null : this.environmentSecret(providerKey);
      // The same value again would push the real previous secret out.
      if (secret === (row ? this.read(ring, row.encryptedWebhookSecret) : fromEnvironment)) {
        throw fail('PAYOUT_SECRET_UNCHANGED', 'This is the current secret already.');
      }
      const replaced =
        row?.encryptedWebhookSecret ??
        (fromEnvironment ? encryptSecret(ring, fromEnvironment) : null);
      const keep = overlapHours > 0 && replaced !== null;
      const data = {
        encryptedWebhookSecret: encryptSecret(ring, secret),
        encryptedPreviousWebhookSecret: keep ? replaced : null,
        previousSecretExpiresAt: keep ? new Date(now.getTime() + overlapHours * 3_600_000) : null,
        rotatedAt: now,
        updatedBy: actor.userId,
      };
      const saved = row
        ? await tx.payoutProviderAccount.update({
            where: { providerKey },
            data: { ...data, version: { increment: 1 } },
            select: { id: true, version: true },
          })
        : await tx.payoutProviderAccount.create({
            data: { ...data, providerKey },
            select: { id: true, version: true },
          });
      await this.record(tx, actor, 'settlement.payout_provider_secret_rotated', saved.id, {
        providerKey,
        version: saved.version,
        overlapHours: keep ? overlapHours : 0,
        replacedEnvironmentValue: !row && fromEnvironment !== null,
      });
    });
    return this.overview();
  }

  /** Ends the overlap now, for a replaced secret that must not be accepted any longer. */
  async retirePrevious(actor: Actor, providerKey: string, input: { expectedVersion: number }) {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.locked(tx, providerKey, input.expectedVersion);
      if (!row?.encryptedPreviousWebhookSecret) {
        throw new DomainError(
          'CONFLICT',
          'PAYOUT_SECRET_NO_PREVIOUS',
          'No replaced secret is being accepted.',
        );
      }
      const saved = await tx.payoutProviderAccount.update({
        where: { providerKey },
        data: {
          encryptedPreviousWebhookSecret: null,
          previousSecretExpiresAt: null,
          updatedBy: actor.userId,
          version: { increment: 1 },
        },
        select: { id: true, version: true },
      });
      await this.record(tx, actor, 'settlement.payout_provider_previous_secret_retired', saved.id, {
        providerKey,
        version: saved.version,
      });
    });
    return this.overview();
  }

  /** Every change of one account is serialised; a change names the version it saw. */
  private async locked(tx: TransactionClient, providerKey: string, expectedVersion: number) {
    const key = `payout-provider-account:${providerKey}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
    const row = await tx.payoutProviderAccount.findUnique({ where: { providerKey } });
    if ((row?.version ?? 0) !== expectedVersion) {
      throw new DomainError(
        'CONFLICT',
        'PAYOUT_PROVIDER_ACCOUNT_CHANGED',
        'The provider account changed since it was read.',
      );
    }
    return row;
  }

  private assertConfigured(providerKey: string): void {
    if (this.provider?.key !== providerKey) {
      throw fail(
        'PAYOUT_PROVIDER_NOT_AVAILABLE',
        'This payout provider is not available in this environment.',
      );
    }
  }

  private environmentSecret(providerKey: string): string | null {
    return this.provider?.key === providerKey ? this.provider.environmentWebhookSecret : null;
  }

  private writingRing(): KeyRing {
    const ring = keyRing(this.env, 'communication-credentials');
    if (!ring) throw fail('CREDENTIALS_KEY_MISSING', 'Secrets cannot be stored on this server.');
    return ring;
  }

  /** The stored value, or null when the keys cannot read it: it is then simply replaced. */
  private read(ring: KeyRing, sealed: string): string | null {
    try {
      return decryptSecret(ring, sealed);
    } catch {
      return null;
    }
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    id: string,
    metadata: Record<string, string | number | boolean>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        requestId: actor.requestId ?? null,
        action,
        resourceType: 'payout_provider_account',
        resourceId: id,
        metadata,
      },
      tx,
    );
  }
}
