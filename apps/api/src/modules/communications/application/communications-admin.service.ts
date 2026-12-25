import { Inject, Injectable } from '@nestjs/common';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { randomInt, randomUUID } from 'node:crypto';
import { DomainError } from '../../../common/errors/domain-error.js';
import { keyRing } from '../../../common/security/key-rings.js';
import { encryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  carries,
  providerHealth,
  type ChainChannel,
  type ProviderAdapter,
} from '../domain/delivery.js';
import { MessageRouter, PROVIDER_ADAPTERS } from './message-router.js';
import { receiptUrl } from './provider-account.js';

/** Test sends allowed per hour: per administrator, and per provider account (they cost money). */
const TEST_SENDS_PER_ACTOR = 5;
const TEST_SENDS_PER_PROVIDER = 20;
const TEST_ACTION = 'communications.test_send';
const HEALTH_WINDOW_HOURS = 24;
const MAX_CREDENTIAL_LENGTH = 1000;

/** The first characters and last two digits: enough to recognise, not enough to identify. */
const mask = (e164: string) => `${e164.slice(0, 4)}…${e164.slice(-2)}`;

const NO_ATTEMPTS = {
  status: providerHealth(0, 0),
  attempts: 0,
  accepted: 0,
  rejected: 0,
  retryable: 0,
  unknown: 0,
  delivered: 0,
  deliveryFailed: 0,
  noReceipt: 0,
  latencyP50Ms: null,
  latencyP95Ms: null,
  lastAttemptAt: null,
  lastErrorClass: null,
};

export interface RouteScope {
  country: string | null;
  marketId: string | null;
  operatorId: string | null;
}

export interface Actor {
  userId: string;
  requestId?: string | null | undefined;
}

const invalid = (code: string, message: string) => new DomainError('INVALID_INPUT', code, message);
const notFound = () =>
  new DomainError('NOT_FOUND', 'PROVIDER_NOT_FOUND', 'There is no such provider.');
const operatorNotFound = () =>
  new DomainError('NOT_FOUND', 'OPERATOR_NOT_FOUND', 'There is no such operator.');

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
    private readonly router: MessageRouter,
    private readonly markets: MarketQueries,
  ) {}

  private usable(): ProviderAdapter[] {
    return this.adapters.filter((a) => !(a.developmentOnly && this.env.NODE_ENV === 'production'));
  }

  async overview() {
    const [providers, routes, operators, markets, health, costs] = await Promise.all([
      this.prisma.messageProvider.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.messageRoute.findMany({
        include: { provider: { select: { code: true } } },
        orderBy: [
          { channel: 'asc' },
          { country: 'asc' },
          { marketId: 'asc' },
          { operatorId: 'asc' },
          { priority: 'asc' },
        ],
      }),
      this.prisma.messageOperator.findMany({ orderBy: [{ country: 'asc' }, { code: 'asc' }] }),
      this.markets.list(),
      this.health(),
      this.costs(),
    ]);
    return {
      adapters: this.usable().map((a) => ({
        key: a.key,
        channels: [...a.channels],
        credentialFields: [...(a.credentialFields ?? [])],
        optionalCredentialFields: [...(a.optionalCredentialFields ?? [])],
      })),
      canStoreCredentials: Boolean(this.env.COMMUNICATION_CREDENTIALS_KEY),
      providers: providers.map((p) => ({
        id: p.id,
        code: p.code,
        adapter: p.adapter,
        enabled: p.enabled,
        hasCredentials: p.encryptedCredentials !== null,
        health: health.get(p.code) ?? NO_ATTEMPTS,
        cost: costs.get(p.code) ?? { amounts: [], unpriced: 0 },
        receiptUrl: this.adapters.find((a) => a.key === p.adapter)?.receipts
          ? (receiptUrl(this.env, p.id) ?? null)
          : null,
      })),
      healthWindowHours: HEALTH_WINDOW_HOURS,
      operators: operators.map((o) => ({
        id: o.id,
        country: o.country,
        code: o.code,
        prefixes: o.prefixes,
      })),
      markets: markets.map((m) => ({ id: m.id, code: m.code, name: m.name })),
      routes: routes.map((r) => ({
        channel: r.channel,
        country: r.country,
        marketId: r.marketId,
        operatorId: r.operatorId,
        priority: r.priority,
        providerId: r.providerId,
        providerCode: r.provider.code,
      })),
    };
  }

  /**
   * Counted from the recorded delivery attempts, test sends included. `accepted` is what the
   * provider took; `delivered` what its receipts later confirmed. The status follows `accepted`
   * only, and none of this changes routing.
   */
  private async health() {
    const since = new Date(Date.now() - HEALTH_WINDOW_HOURS * 3600_000);
    const rows = await this.prisma.$queryRaw<
      Array<{
        code: string;
        attempts: number;
        accepted: number;
        rejected: number;
        retryable: number;
        unknown: number;
        delivered: number;
        deliveryFailed: number;
        noReceipt: number;
        p50: number;
        p95: number;
        lastAt: Date;
        lastError: string | null;
      }>
    >`
      SELECT a.provider_code AS code, count(*)::int AS attempts,
             count(*) FILTER (WHERE outcome = 'ACCEPTED')::int AS accepted,
             count(*) FILTER (WHERE outcome = 'REJECTED')::int AS rejected,
             count(*) FILTER (WHERE outcome = 'RETRYABLE')::int AS retryable,
             count(*) FILTER (WHERE outcome = 'UNKNOWN')::int AS unknown,
             count(*) FILTER (WHERE outcome = 'ACCEPTED' AND r.state = 'DELIVERED')::int
               AS delivered,
             count(*) FILTER (WHERE outcome = 'ACCEPTED' AND r.state = 'FAILED')::int
               AS "deliveryFailed",
             count(*) FILTER (WHERE outcome = 'ACCEPTED'
               AND (r.state IS NULL OR r.state IN ('UNKNOWN', 'ACCEPTED')))::int AS "noReceipt",
             percentile_disc(0.5) WITHIN GROUP (ORDER BY latency_ms)::int AS p50,
             percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms)::int AS p95,
             max(a.created_at) AS "lastAt",
             (array_agg(error_class ORDER BY a.created_at DESC, a.id DESC)
                FILTER (WHERE error_class IS NOT NULL))[1] AS "lastError"
        FROM message_delivery_attempts a
        LEFT JOIN message_delivery_receipts r
          ON r.provider_code = a.provider_code
         AND r.provider_message_hash = a.provider_message_hash
       WHERE a.created_at >= ${since}
       GROUP BY a.provider_code`;
    return new Map(
      rows.map(({ code, p50, p95, lastAt, lastError, ...counts }) => [
        code,
        {
          ...counts,
          status: providerHealth(counts.attempts, counts.accepted),
          latencyP50Ms: p50,
          latencyP95Ms: p95,
          lastAttemptAt: lastAt.toISOString(),
          lastErrorClass: lastError,
        },
      ]),
    );
  }

  /**
   * What the providers reported in the same window, summed exactly in PostgreSQL, per provider and
   * currency and never across currencies. A receipt's price replaces the send answer's. `unpriced`
   * counts messages that went, or may have, without a reported price: unknown, not free.
   */
  private async costs() {
    const since = new Date(Date.now() - HEALTH_WINDOW_HOURS * 3600_000);
    const rows = await this.prisma.$queryRaw<
      Array<{ code: string; amount: string | null; currency: string | null; messages: number }>
    >`
      SELECT code, currency, sum(amount::numeric)::text AS amount, count(*)::int AS messages
        FROM (
          SELECT a.provider_code AS code,
                 COALESCE(r.price_amount, a.price_amount) AS amount,
                 CASE WHEN r.price_amount IS NULL THEN a.price_currency
                      ELSE r.price_currency END AS currency
            FROM message_delivery_attempts a
            LEFT JOIN message_delivery_receipts r
              ON r.provider_code = a.provider_code
             AND r.provider_message_hash = a.provider_message_hash
           WHERE a.created_at >= ${since}
             AND (a.outcome IN ('ACCEPTED', 'UNKNOWN')
               OR COALESCE(r.price_amount, a.price_amount) IS NOT NULL)
        ) priced
       GROUP BY code, (amount IS NULL), currency
       ORDER BY code, currency`;
    const costs = new Map<
      string,
      {
        amounts: Array<{ currency: string | null; amount: string; messages: number }>;
        unpriced: number;
      }
    >();
    for (const { code, amount, currency, messages } of rows) {
      const entry = costs.get(code) ?? { amounts: [], unpriced: 0 };
      if (amount === null) entry.unpriced += messages;
      else entry.amounts.push({ currency, amount, messages });
      costs.set(code, entry);
    }
    return costs;
  }

  private adapterFor(key: string): ProviderAdapter {
    const adapter = this.usable().find((a) => a.key === key);
    if (!adapter) throw invalid('UNKNOWN_ADAPTER', 'This adapter is not available here.');
    return adapter;
  }

  private seal(adapter: ProviderAdapter, credentials: Record<string, unknown>): string {
    const ring = keyRing(this.env, 'communication-credentials');
    if (!ring) {
      throw new DomainError(
        'RULE_VIOLATION',
        'CREDENTIALS_KEY_MISSING',
        'This server has no key for storing provider credentials.',
      );
    }
    const fields = adapter.credentialFields ?? [];
    const optional = adapter.optionalCredentialFields ?? [];
    const complete =
      fields.every((f) => f in credentials) &&
      Object.entries(credentials).every(
        ([f, v]) =>
          (fields.includes(f) || optional.includes(f)) &&
          typeof v === 'string' &&
          v.length > 0 &&
          // Meta's access tokens are long.
          v.length <= MAX_CREDENTIAL_LENGTH,
      );
    if (!complete) {
      const also = optional.length ? `, and may have: ${optional.join(', ')}` : '';
      throw invalid('INVALID_CREDENTIALS', `Credentials need: ${fields.join(', ')}${also}.`);
    }
    const refusal = adapter.refuseCredentials?.(credentials as Record<string, string>);
    if (refusal) throw invalid(refusal.code, refusal.message);
    return encryptSecret(ring, JSON.stringify(credentials));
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

  /** Replaces one chain (a channel and one scope, or the default) in the given order. */
  async setRoutes(
    actor: Actor,
    input: { channel: ChainChannel; providerIds: string[] } & RouteScope,
  ) {
    const { channel, providerIds, country, marketId, operatorId } = input;
    const scope: RouteScope = { country, marketId, operatorId };
    const scoped = Object.values(scope).filter((v) => v !== null).length;
    if (scoped > 1) {
      throw invalid('ONE_SCOPE_ONLY', 'A chain is for a country, a market or an operator.');
    }
    if (channel === 'EMAIL' && scoped > 0) {
      throw invalid('SCOPE_NOT_APPLICABLE', 'Email has only a default chain.');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.lockRouting(tx);
      if (marketId && !(await this.markets.get(marketId, tx))) {
        throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'There is no such market.');
      }
      if (operatorId && !(await tx.messageOperator.count({ where: { id: operatorId } }))) {
        throw operatorNotFound();
      }
      const providers = await tx.messageProvider.findMany({ where: { id: { in: providerIds } } });
      if (providers.length !== providerIds.length) throw notFound();
      for (const p of providers) {
        if (!carries(this.adapterFor(p.adapter).channels, channel)) {
          throw invalid('CHANNEL_NOT_SUPPORTED', `${p.code} cannot send ${channel}.`);
        }
      }
      // D-065: in a phone chain an SMS provider comes before any WhatsApp-only one, because a
      // number without WhatsApp may be accepted and then nothing else is tried. That is the same
      // as: the first provider can send SMS. Only new chains; routing at send time is unchanged.
      const first = providers.find((p) => p.id === providerIds[0]);
      if (channel === 'SMS' && first && !this.adapterFor(first.adapter).channels.includes('SMS')) {
        throw invalid('SMS_FIRST_REQUIRED', 'Put an SMS provider before any WhatsApp provider.');
      }
      // The whole scope with its nulls: a country chain must not touch operator or market chains.
      await tx.messageRoute.deleteMany({ where: { channel, ...scope } });
      await tx.messageRoute.createMany({
        data: providerIds.map((providerId, priority) => ({
          providerId,
          channel,
          ...scope,
          priority,
        })),
      });
      await this.record(tx, actor, 'communications.routes_replaced', null, {
        channel,
        ...scope,
        providerIds,
      });
    });
    return this.overview();
  }

  async createOperator(actor: Actor, input: { country: string; code: string; prefixes: string[] }) {
    const { country, code, prefixes } = input;
    await this.prisma.$transaction(async (tx) => {
      await this.lockRouting(tx);
      const existing = await tx.messageOperator.findMany({ where: { country } });
      if (existing.some((o) => o.code === code)) {
        throw new DomainError('CONFLICT', 'OPERATOR_CODE_TAKEN', 'This code is already used.');
      }
      if (existing.some((o) => o.prefixes.some((p) => prefixes.includes(p)))) {
        throw new DomainError('CONFLICT', 'PREFIX_TAKEN', 'Another operator has this prefix.');
      }
      const created = await tx.messageOperator.create({ data: { country, code, prefixes } });
      await this.record(tx, actor, 'communications.operator_created', created.id, {
        country,
        code,
        prefixes,
      });
    });
    return this.overview();
  }

  /** Removes the operator and its chain. */
  async deleteOperator(actor: Actor, id: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockRouting(tx);
      const { count } = await tx.messageOperator.deleteMany({ where: { id } });
      if (!count) throw operatorNotFound();
      await this.record(tx, actor, 'communications.operator_deleted', id, {});
    });
    return this.overview();
  }

  /**
   * Sends one throwaway code through one provider, which may still be disabled. The number and the
   * code are neither stored nor returned; the audit keeps a masked number.
   */
  async testSend(actor: Actor, input: { providerId: string; phone: string }) {
    const phone = parsePhoneNumberFromString(input.phone);
    if (!phone?.isValid()) {
      throw invalid('INVALID_PHONE', 'Enter the number in international form, starting with +.');
    }
    const provider = await this.prisma.messageProvider.findUnique({
      where: { id: input.providerId },
    });
    if (!provider) throw notFound();
    const adapter = this.adapterFor(provider.adapter);
    if (!carries(adapter.channels, 'SMS')) {
      throw invalid('CHANNEL_NOT_SUPPORTED', `${provider.code} cannot send codes to phones.`);
    }
    this.assertCanEnable(adapter, provider.encryptedCredentials !== null);

    const referenceId = randomUUID();
    // The audit rows are the rate-limit counter, so the limit holds across API instances.
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('communications.test_send'))::text`;
      const recent = { action: TEST_ACTION, occurredAt: { gt: new Date(Date.now() - 3600_000) } };
      const mine = await tx.auditLog.count({ where: { ...recent, actorId: actor.userId } });
      const onProvider = await tx.auditLog.count({ where: { ...recent, resourceId: provider.id } });
      if (mine >= TEST_SENDS_PER_ACTOR || onProvider >= TEST_SENDS_PER_PROVIDER) {
        throw new DomainError(
          'RATE_LIMITED',
          'TEST_SEND_LIMIT',
          'Too many test messages in the last hour.',
        );
      }
      await this.record(tx, actor, TEST_ACTION, provider.id, {
        providerCode: provider.code,
        to: mask(phone.number),
        referenceId,
      });
    });
    // Outside the transaction: no external call while holding a lock.
    const result = await this.router.sendThrough(provider, {
      referenceId,
      channel: 'SMS',
      target: phone.number,
      purpose: 'TEST',
      code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
    });
    if (!result) throw invalid('UNKNOWN_ADAPTER', 'This adapter is not available here.');
    return {
      outcome: result.outcome,
      errorClass: result.errorClass ?? null,
      latencyMs: result.latencyMs,
    };
  }

  private async lockRouting(tx: TransactionClient): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('communications.routes'))::text`;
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
