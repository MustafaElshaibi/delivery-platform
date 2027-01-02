import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { keyRing } from '../../../common/security/key-rings.js';
import { decryptSecret, encryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import type { PaymentConnectionCheck, PaymentProvider } from '../domain/payment-provider.js';
import { isStripeTestSecretKey } from '../domain/stripe-rules.js';
import { orderedPaymentProviders, type PaymentCapability } from '../domain/provider-routing.js';
import { PAYMENT_PROVIDER, type ConfiguredPaymentProvider } from './payment-provider.token.js';

type Actor = { userId: string; requestId?: string | null };
type Scope = {
  method: string;
  country: string | null;
  marketId: string | null;
  currency: string | null;
};
/** The stored health after a test. A provider that did not answer leaves the credentials untested. */
const CONNECTION_HEALTH: Record<PaymentConnectionCheck, 'HEALTHY' | 'FAILING' | 'UNTESTED'> = {
  OK: 'HEALTHY',
  CREDENTIALS_MISSING: 'FAILING',
  CREDENTIALS_REFUSED: 'FAILING',
  UNAVAILABLE: 'UNTESTED',
};
const fail = (code: string) => new DomainError('INVALID_INPUT', code, code);

@Injectable()
export class PaymentRegistryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly markets: MarketQueries,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(PAYMENT_PROVIDER) private readonly configured: ConfiguredPaymentProvider,
  ) {}

  private adapters(): PaymentProvider[] {
    return this.configured ? [this.configured] : [];
  }
  /** Providers whose status reads carry a processing fee (§4.7). */
  feeReportingKeys(): string[] {
    return this.adapters()
      .filter((a) => a.capabilities.reportsFee)
      .map((a) => a.key);
  }
  private adapter(key: string): PaymentProvider {
    const found = this.adapters().find((a) => a.key === key);
    if (!found) throw fail('PAYMENT_ADAPTER_UNAVAILABLE');
    return found;
  }
  private checkMode(key: string, mode: string): void {
    if (mode === 'PRODUCTION' && this.adapter(key).developmentOnly)
      throw fail('DEVELOPMENT_ADAPTER');
    // Stripe is test mode only until production eligibility is verified (D-018a, S2).
    if (mode === 'PRODUCTION' && this.adapter(key).testModeOnly)
      throw fail('TEST_MODE_ONLY_ADAPTER');
    if (mode === 'PRODUCTION' && this.env.NODE_ENV !== 'production')
      throw fail('PRODUCTION_MODE_UNAVAILABLE');
  }
  private seal(
    providerKey: string,
    credentials: Record<string, unknown>,
    existingSealed: string | null = null,
  ): string {
    if (providerKey === 'stripe' && !isStripeTestSecretKey(credentials['secretKey']))
      throw fail('STRIPE_TEST_KEY_REQUIRED');
    const ring = keyRing(this.env, 'communication-credentials');
    if (providerKey === 'stripe') this.checkStripeWebhookCredentials(credentials, existingSealed);
    if (!ring) throw fail('CREDENTIALS_KEY_MISSING');
    if (
      !Object.keys(credentials).length ||
      Object.values(credentials).some((v) => typeof v !== 'string' || !v || v.length > 200)
    )
      throw fail('INVALID_CREDENTIALS');
    return encryptSecret(ring, JSON.stringify(credentials));
  }
  /**
   * Stripe webhook credentials (T-PAYMENT-007). Replacing credentials replaces every field, so a
   * key rotation that drops the signing secret would silently stop all webhooks: refused. A
   * non-Connect Stripe account never sends `account`, so an expected account would refuse every
   * event: refused too.
   *
   * Saved credentials that cannot be read (a lost or removed key) say nothing about which fields
   * they held, so only the full set replaces them: a partial one could silently drop the signing
   * secret.
   */
  private checkStripeWebhookCredentials(
    credentials: Record<string, unknown>,
    existingSealed: string | null,
  ): void {
    const secret = credentials['webhookSigningSecret'];
    const ring = keyRing(this.env, 'communication-credentials');
    if (secret !== undefined) {
      if (typeof secret !== 'string' || !/^whsec_.{16,}$/.test(secret))
        throw fail('STRIPE_WEBHOOK_SECRET_INVALID');
    } else if (existingSealed && ring) {
      let existing: Record<string, unknown>;
      try {
        existing = JSON.parse(decryptSecret(ring, existingSealed)) as Record<string, unknown>;
      } catch {
        throw new DomainError(
          'INVALID_INPUT',
          'STORED_CREDENTIALS_UNREADABLE',
          'The saved credentials cannot be read. Enter every field again.',
        );
      }
      if (existing['webhookSigningSecret']) throw fail('STRIPE_WEBHOOK_SECRET_REQUIRED');
    }
    if (credentials['expectedAccountRef'] !== undefined)
      throw fail('STRIPE_ACCOUNT_REF_UNSUPPORTED');
  }
  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    id: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        requestId: actor.requestId ?? null,
        action,
        resourceType: 'payment_provider',
        resourceId: id,
        metadata,
      },
      tx,
    );
  }

  async overview() {
    const [providers, routes] = await Promise.all([
      this.prisma.paymentProviderConfig.findMany({ orderBy: { providerKey: 'asc' } }),
      this.prisma.paymentProviderRoute.findMany({ orderBy: { priority: 'asc' } }),
    ]);
    return {
      adapters: this.adapters().map((a) => ({
        key: a.key,
        developmentOnly: a.developmentOnly,
        capabilities: a.capabilities,
      })),
      canStoreCredentials: Boolean(this.env.COMMUNICATION_CREDENTIALS_KEY),
      providers: providers.map((p) => ({
        id: p.id,
        providerKey: p.providerKey,
        mode: p.mode,
        enabled: p.enabled,
        hasCredentials: p.encryptedCredentials !== null,
        healthStatus: p.healthStatus,
        lastTestAt: p.lastTestAt?.toISOString() ?? null,
        webhookStatus: p.webhookStatus,
        reconciliationStatus: p.reconciliationStatus,
      })),
      routes: routes.map((r) => ({
        providerId: r.providerId,
        method: r.method,
        country: r.country,
        marketId: r.marketId,
        currency: r.currency,
        priority: r.priority,
      })),
    };
  }

  async create(
    actor: Actor,
    input: {
      providerKey: string;
      mode: 'SANDBOX' | 'PRODUCTION';
      credentials?: Record<string, unknown>;
    },
  ) {
    this.adapter(input.providerKey);
    this.checkMode(input.providerKey, input.mode);
    const sealed = input.credentials ? this.seal(input.providerKey, input.credentials) : null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const p = await tx.paymentProviderConfig.create({
          data: { providerKey: input.providerKey, mode: input.mode, encryptedCredentials: sealed },
        });
        await this.record(tx, actor, 'payments.provider_created', p.id, {
          providerKey: p.providerKey,
          mode: p.mode,
          credentialsSet: sealed !== null,
        });
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'P2002') {
        throw new DomainError(
          'CONFLICT',
          'PAYMENT_PROVIDER_EXISTS',
          'Provider already configured.',
        );
      }
      throw error;
    }
    return this.overview();
  }

  async update(
    actor: Actor,
    id: string,
    input: {
      enabled?: boolean;
      credentials?: Record<string, unknown>;
      webhookStatus?: string;
      reconciliationStatus?: string;
    },
  ) {
    await this.prisma.$transaction(async (tx) => {
      const p = await tx.paymentProviderConfig.findUnique({ where: { id } });
      if (!p)
        throw new DomainError(
          'NOT_FOUND',
          'PAYMENT_PROVIDER_NOT_FOUND',
          'Payment provider not found.',
        );
      if (input.enabled || input.credentials) {
        this.adapter(p.providerKey);
        this.checkMode(p.providerKey, p.mode);
      }
      const sealed = input.credentials
        ? this.seal(p.providerKey, input.credentials, p.encryptedCredentials)
        : undefined;
      await tx.paymentProviderConfig.update({
        where: { id },
        data: {
          enabled: input.enabled,
          encryptedCredentials: sealed,
          // The last test was of the credentials that are replaced here.
          ...(sealed === undefined ? {} : { healthStatus: 'UNTESTED', lastTestAt: null }),
          webhookStatus: input.webhookStatus,
          reconciliationStatus: input.reconciliationStatus,
        },
      });
      await this.record(tx, actor, 'payments.provider_updated', id, {
        enabled: input.enabled,
        credentialsReplaced: sealed !== undefined,
        webhookStatus: input.webhookStatus,
        reconciliationStatus: input.reconciliationStatus,
      });
    });
    return this.overview();
  }

  async setRoutes(actor: Actor, input: Scope & { providerIds: string[] }) {
    if (input.method === 'CASH') throw fail('CASH_HAS_NO_PROVIDER');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('payments.routes'))::text`;
      if (input.marketId) {
        const market = await this.markets.get(input.marketId, tx);
        if (!market) throw fail('MARKET_NOT_FOUND');
        if (input.country && market.countryCode !== input.country)
          throw fail('MARKET_COUNTRY_MISMATCH');
        if (input.currency && market.currencyCode !== input.currency)
          throw fail('MARKET_CURRENCY_MISMATCH');
      }
      const providers = await tx.paymentProviderConfig.findMany({
        where: { id: { in: input.providerIds } },
      });
      if (providers.length !== input.providerIds.length) throw fail('PAYMENT_PROVIDER_NOT_FOUND');
      for (const p of providers) {
        this.adapter(p.providerKey);
        this.checkMode(p.providerKey, p.mode);
      }
      await tx.paymentProviderRoute.deleteMany({
        where: {
          method: input.method,
          country: input.country,
          marketId: input.marketId,
          currency: input.currency,
        },
      });
      await tx.paymentProviderRoute.createMany({
        data: input.providerIds.map((providerId, priority) => ({
          providerId,
          priority,
          method: input.method,
          country: input.country,
          marketId: input.marketId,
          currency: input.currency,
        })),
      });
      await this.record(tx, actor, 'payments.routes_replaced', null, { ...input });
    });
    return this.overview();
  }

  /** New attempts only. The caller must retain the chosen provider after UNKNOWN. */
  async resolve(input: {
    method: string;
    country: string;
    marketId: string;
    currency: string;
    mode: 'SANDBOX' | 'PRODUCTION';
    capability: PaymentCapability;
  }) {
    const routes = await this.prisma.paymentProviderRoute.findMany({
      where: { method: input.method },
      include: { provider: true },
    });
    return orderedPaymentProviders(
      routes.map((r) => ({
        providerId: r.providerId,
        providerKey: r.provider.providerKey,
        mode: r.provider.mode,
        enabled: r.provider.enabled,
        method: r.method,
        country: r.country,
        marketId: r.marketId,
        currency: r.currency,
        priority: r.priority,
      })),
      this.adapters(),
      input,
    );
  }

  /**
   * The first eligible route for a NEW attempt, with the config row it belongs to (the attempt
   * is bound to that config for life). Null when no enabled route can take the payment.
   */
  async resolveRoute(input: {
    method: string;
    country: string;
    marketId: string;
    currency: string;
    mode: 'SANDBOX' | 'PRODUCTION';
    capability: PaymentCapability;
  }): Promise<{
    configId: string;
    adapter: PaymentProvider;
    mode: 'SANDBOX' | 'PRODUCTION';
  } | null> {
    const [adapter] = await this.resolve(input);
    if (!adapter) return null;
    const config = await this.prisma.paymentProviderConfig.findUnique({
      where: { providerKey_mode: { providerKey: adapter.key, mode: input.mode } },
      select: { id: true },
    });
    return config ? { configId: config.id, adapter, mode: input.mode } : null;
  }

  /** The adapter for a stored provider key (reads, expiry and reconciliation of old attempts). */
  adapterFor(key: string): PaymentProvider | null {
    return this.adapters().find((a) => a.key === key) ?? null;
  }

  async testConnection(actor: Actor, id: string) {
    const p = await this.prisma.paymentProviderConfig.findUnique({ where: { id } });
    if (!p)
      throw new DomainError(
        'NOT_FOUND',
        'PAYMENT_PROVIDER_NOT_FOUND',
        'Payment provider not found.',
      );
    const adapter = this.adapter(p.providerKey);
    this.checkMode(p.providerKey, p.mode);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('payments.test_connection'))::text`;
      const recent = {
        action: 'payments.test_connection',
        occurredAt: { gt: new Date(Date.now() - 3600_000) },
      };
      if (
        (await tx.auditLog.count({ where: { ...recent, actorId: actor.userId } })) >= 5 ||
        (await tx.auditLog.count({ where: { ...recent, resourceId: id } })) >= 20
      )
        throw new DomainError('RATE_LIMITED', 'PAYMENT_TEST_LIMIT', 'Too many tests.');
      await this.record(tx, actor, 'payments.test_connection', id, {});
    });
    // Outside the transaction: the provider may take seconds to answer.
    const result = await adapter.checkConnection();
    const status = CONNECTION_HEALTH[result];
    // Only for the credentials that were tested: replaced meanwhile, they are untested again.
    await this.prisma.paymentProviderConfig.updateMany({
      where: { id, encryptedCredentials: p.encryptedCredentials },
      data: { healthStatus: status, lastTestAt: new Date() },
    });
    return { status, result };
  }
}
