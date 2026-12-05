import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { encryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { MessageChannel, ProviderAdapter } from '../domain/delivery.js';
import { PROVIDER_ADAPTERS } from './message-router.js';

export interface Actor {
  userId: string;
  requestId?: string | null | undefined;
}

const invalid = (code: string, message: string) => new DomainError('INVALID_INPUT', code, message);
const notFound = () =>
  new DomainError('NOT_FOUND', 'PROVIDER_NOT_FOUND', 'There is no such provider.');

/**
 * Administration of providers and routes (D-019). Credentials are write-only: encrypted on the way
 * in, never returned, never audited. Every change is audited.
 */
@Injectable()
export class CommunicationsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(PROVIDER_ADAPTERS) private readonly adapters: readonly ProviderAdapter[],
  ) {}

  private usable(): ProviderAdapter[] {
    return this.adapters.filter((a) => !(a.developmentOnly && this.env.NODE_ENV === 'production'));
  }

  async overview() {
    const [providers, routes] = await Promise.all([
      this.prisma.messageProvider.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.messageRoute.findMany({
        include: { provider: { select: { code: true } } },
        orderBy: [{ channel: 'asc' }, { country: 'asc' }, { priority: 'asc' }],
      }),
    ]);
    return {
      adapters: this.usable().map((a) => ({
        key: a.key,
        channels: [...a.channels],
        credentialFields: [...(a.credentialFields ?? [])],
      })),
      canStoreCredentials: Boolean(this.env.COMMUNICATION_CREDENTIALS_KEY),
      providers: providers.map((p) => ({
        id: p.id,
        code: p.code,
        adapter: p.adapter,
        enabled: p.enabled,
        hasCredentials: p.encryptedCredentials !== null,
      })),
      routes: routes.map((r) => ({
        channel: r.channel,
        country: r.country,
        priority: r.priority,
        providerId: r.providerId,
        providerCode: r.provider.code,
      })),
    };
  }

  private adapterFor(key: string): ProviderAdapter {
    const adapter = this.usable().find((a) => a.key === key);
    if (!adapter) throw invalid('UNKNOWN_ADAPTER', 'This adapter is not available here.');
    return adapter;
  }

  private seal(adapter: ProviderAdapter, credentials: Record<string, unknown>): string {
    const key = this.env.COMMUNICATION_CREDENTIALS_KEY;
    if (!key) {
      throw new DomainError(
        'RULE_VIOLATION',
        'CREDENTIALS_KEY_MISSING',
        'This server has no key for storing provider credentials.',
      );
    }
    const fields = adapter.credentialFields ?? [];
    const complete =
      Object.keys(credentials).length === fields.length &&
      fields.every((f) => {
        const v = credentials[f];
        return typeof v === 'string' && v.length > 0 && v.length <= 200;
      });
    if (!complete) {
      throw invalid('INVALID_CREDENTIALS', `Credentials need exactly: ${fields.join(', ')}.`);
    }
    return encryptSecret(key, JSON.stringify(credentials));
  }

  private assertCanEnable(adapter: ProviderAdapter, hasCredentials: boolean): void {
    if (adapter.credentialFields?.length && !hasCredentials) {
      throw invalid('CREDENTIALS_REQUIRED', 'Add the credentials before enabling this provider.');
    }
  }

  async create(
    actor: Actor,
    input: { code: string; adapter: string; credentials?: Record<string, unknown> },
  ) {
    const adapter = this.adapterFor(input.adapter);
    const encryptedCredentials = input.credentials ? this.seal(adapter, input.credentials) : null;
    await this.prisma.$transaction(async (tx) => {
      const taken = await tx.messageProvider.findUnique({ where: { code: input.code } });
      if (taken) {
        throw new DomainError('CONFLICT', 'PROVIDER_CODE_TAKEN', 'This code is already used.');
      }
      const created = await tx.messageProvider.create({
        data: { code: input.code, adapter: input.adapter, encryptedCredentials },
      });
      await this.record(tx, actor, 'communications.provider_created', created.id, {
        code: input.code,
        adapter: input.adapter,
        credentialsSet: encryptedCredentials !== null,
      });
    });
    return this.overview();
  }

  async update(
    actor: Actor,
    id: string,
    input: { enabled?: boolean; credentials?: Record<string, unknown> },
  ) {
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.messageProvider.findUnique({ where: { id } });
      if (!current) throw notFound();
      // A provider whose adapter is gone can still be switched off.
      const needsAdapter = input.enabled === true || input.credentials !== undefined;
      const adapter = needsAdapter ? this.adapterFor(current.adapter) : undefined;
      const sealed =
        adapter && input.credentials ? this.seal(adapter, input.credentials) : undefined;
      if (adapter && input.enabled) {
        this.assertCanEnable(adapter, Boolean(sealed ?? current.encryptedCredentials));
      }
      await tx.messageProvider.update({
        where: { id },
        data: {
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...(sealed ? { encryptedCredentials: sealed } : {}),
        },
      });
      await this.record(tx, actor, 'communications.provider_updated', id, {
        enabled: input.enabled,
        credentialsReplaced: sealed !== undefined,
      });
    });
    return this.overview();
  }

  /** Replaces one chain (a channel, for one country or the default) in the given order. */
  async setRoutes(
    actor: Actor,
    input: { channel: MessageChannel; country: string | null; providerIds: string[] },
  ) {
    const { channel, country, providerIds } = input;
    if (channel === 'EMAIL' && country !== null) {
      throw invalid('COUNTRY_NOT_APPLICABLE', 'Email chains have no country.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('communications.routes'))::text`;
      const providers = await tx.messageProvider.findMany({ where: { id: { in: providerIds } } });
      if (providers.length !== providerIds.length) throw notFound();
      for (const p of providers) {
        if (!this.adapterFor(p.adapter).channels.includes(channel)) {
          throw invalid('CHANNEL_NOT_SUPPORTED', `${p.code} cannot send ${channel}.`);
        }
      }
      await tx.messageRoute.deleteMany({ where: { channel, country } });
      await tx.messageRoute.createMany({
        data: providerIds.map((providerId, priority) => ({
          providerId,
          channel,
          country,
          priority,
        })),
      });
      await this.record(tx, actor, 'communications.routes_replaced', null, {
        channel,
        country,
        providerIds,
      });
    });
    return this.overview();
  }

  private record(
    tx: Parameters<AuditLogService['record']>[1],
    actor: Actor,
    action: string,
    resourceId: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        requestId: actor.requestId ?? null,
        action,
        resourceType: 'message_provider',
        resourceId,
        metadata,
      },
      tx,
    );
  }
}
