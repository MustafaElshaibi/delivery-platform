import { Inject, Injectable, Optional } from '@nestjs/common';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { PinoLogger } from 'nestjs-pino';
import { keyRing } from '../../../common/security/key-rings.js';
import { decryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { reportUnreadableSecret } from '../../../platform/observability/secret-metrics.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { TemplateResolver } from '../../notifications/notifications.public.js';
import {
  matchOperator,
  selectChain,
  type Destination,
  type OutboundMessage,
  type ProviderAdapter,
  type ProviderResult,
  type RouteEntry,
} from '../domain/delivery.js';

export const PROVIDER_ADAPTERS = Symbol('PROVIDER_ADAPTERS');
export const PROVIDER_TIMEOUT_MS = Symbol('PROVIDER_TIMEOUT_MS');
const DEFAULT_TIMEOUT_MS = 10_000;

/** SENT: accepted. UNKNOWN: may still arrive. FAILED: no provider took it. */
export type RoutedResult = 'SENT' | 'UNKNOWN' | 'FAILED';

/**
 * Walks the configured provider chain for one message with one code (ADR-0026). A refusal moves
 * to the next provider; no answer stops the walk, because the message may still arrive. Provider
 * problems never throw; only database errors do.
 */
@Injectable()
export class MessageRouter {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(PROVIDER_ADAPTERS) private readonly adapters: readonly ProviderAdapter[],
    private readonly logger: PinoLogger,
    private readonly markets: MarketQueries,
    @Optional() @Inject(PROVIDER_TIMEOUT_MS) private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
    @Optional() private readonly templates?: TemplateResolver,
    @Optional() private readonly policies?: PolicyResolver,
  ) {}

  async send(message: OutboundMessage): Promise<RoutedResult> {
    return (await this.dispatch(message)).result;
  }

  /**
   * Like {@link send}, and says whether trying again later could work: a provider answered
   * RETRYABLE and none took the message or may have.
   */
  async dispatch(message: OutboundMessage): Promise<{ result: RoutedResult; retryable: boolean }> {
    let retryable = false;
    const destination = await this.destinationOf(message);
    message = await this.withTemplateText(message, destination);
    for (const route of await this.chainFor(message, destination)) {
      const adapter = this.usableAdapter(route.adapter, message);
      if (!adapter) continue;
      const result = await this.handOver(adapter, route, message);
      if (result.outcome === 'ACCEPTED') return { result: 'SENT', retryable: false };
      if (result.outcome === 'UNKNOWN') return { result: 'UNKNOWN', retryable: false };
      retryable ||= result.outcome === 'RETRYABLE';
    }
    this.logger.warn(
      { referenceId: message.referenceId, channel: message.channel },
      'No communication provider accepted the message',
    );
    return { result: 'FAILED', retryable };
  }

  /** One named provider, no chain: the administrator's test send. The attempt is recorded. */
  async sendThrough(
    provider: { code: string; adapter: string; encryptedCredentials: string | null },
    message: OutboundMessage,
  ): Promise<(ProviderResult & { latencyMs: number }) | undefined> {
    const adapter = this.usableAdapter(provider.adapter, message);
    if (!adapter) return undefined;
    const { code, adapter: key, encryptedCredentials } = provider;
    return this.handOver(
      adapter,
      { providerCode: code, adapter: key, encryptedCredentials },
      message,
    );
  }

  private async handOver(
    adapter: ProviderAdapter,
    route: Pick<RouteEntry, 'providerCode' | 'adapter' | 'encryptedCredentials'>,
    message: OutboundMessage,
  ): Promise<ProviderResult & { latencyMs: number }> {
    const startedAt = Date.now();
    const result = await this.attempt(adapter, message, route);
    const latencyMs = Date.now() - startedAt;
    await this.prisma.messageDeliveryAttempt.create({
      data: {
        referenceId: message.referenceId,
        channel: message.channel,
        providerCode: route.providerCode,
        adapter: route.adapter,
        outcome: result.outcome,
        errorClass: result.errorClass?.slice(0, 64) ?? null,
        latencyMs,
      },
    });
    return { ...result, latencyMs };
  }

  /**
   * Country from the number; operator from the configured prefixes; market only when the country
   * has exactly one, because a message does not say which market its recipient belongs to.
   */
  private async destinationOf(message: OutboundMessage): Promise<Destination> {
    if (message.channel !== 'SMS') return {};
    const phone = parsePhoneNumberFromString(message.target);
    const country = phone?.country;
    if (!phone || !country) return {};
    const [operators, markets] = await Promise.all([
      this.prisma.messageOperator.findMany({ where: { country } }),
      this.markets.inCountry(country),
    ]);
    return {
      country,
      marketId: markets.length === 1 ? markets[0] : undefined,
      operatorId: matchOperator(operators, country, phone.nationalNumber),
    };
  }

  private usableAdapter(key: string, message: OutboundMessage): ProviderAdapter | undefined {
    const adapter = this.adapters.find((a) => a.key === key);
    if (!adapter?.channels.includes(message.channel)) return undefined;
    if (adapter.developmentOnly && this.env.NODE_ENV === 'production') return undefined;
    return adapter;
  }

  /**
   * A published `auth.otp` template for this country or market (T-NOTIFY-002); without one, or on
   * any problem, the message keeps its built-in text. The text is made once, so every provider
   * in the chain sends the same words.
   */
  private async withTemplateText(
    message: OutboundMessage,
    destination: Destination,
  ): Promise<OutboundMessage> {
    if (!this.templates || message.channel !== 'SMS' || !('code' in message)) return message;
    const brand = await this.policies?.require('platform.branding', {}).catch(() => undefined);
    const rendered = await this.templates.render({
      key: 'auth.otp',
      channel: 'SMS',
      values: { code: message.code, platformName: brand?.nameEn },
      marketId: destination.marketId,
      country: destination.country,
    });
    return rendered ? { ...message, text: rendered.body } : message;
  }

  private async chainFor(
    message: OutboundMessage,
    destination: Destination,
  ): Promise<RouteEntry[]> {
    const rows = await this.prisma.messageRoute.findMany({
      where: { channel: message.channel, provider: { enabled: true } },
      include: { provider: true },
    });
    if (rows.length === 0) {
      // Without any configured route, email uses SMTP_URL when set; local development keeps
      // codes in Redis (OTP_PROVIDER=dev).
      const configured = await this.prisma.messageRoute.count({
        where: { channel: message.channel },
      });
      if (configured === 0 && message.channel === 'EMAIL' && this.env.SMTP_URL) {
        return [{ providerCode: 'smtp-env', adapter: 'smtp', country: null, priority: 0 }];
      }
      return configured === 0 && this.env.OTP_PROVIDER === 'dev'
        ? [{ providerCode: 'dev', adapter: 'dev', country: null, priority: 0 }]
        : [];
    }
    return selectChain(
      rows.map((r) => ({
        providerCode: r.provider.code,
        adapter: r.provider.adapter,
        country: r.country,
        marketId: r.marketId,
        operatorId: r.operatorId,
        priority: r.priority,
        encryptedCredentials: r.provider.encryptedCredentials,
      })),
      destination,
    );
  }

  /** Unreadable credentials count as none: the adapter reports them missing. */
  private open(sealed: string, provider: string): Record<string, string> | undefined {
    const ring = keyRing(this.env, 'communication-credentials');
    let failure: unknown;
    if (ring) {
      try {
        return JSON.parse(decryptSecret(ring, sealed)) as Record<string, string>;
      } catch (error) {
        failure = error;
      }
    }
    reportUnreadableSecret(this.logger, 'communication-credentials', { provider }, failure);
    return undefined;
  }

  private async attempt(
    adapter: ProviderAdapter,
    message: OutboundMessage,
    route: Pick<RouteEntry, 'providerCode' | 'encryptedCredentials'>,
  ): Promise<ProviderResult> {
    const credentials = route.encryptedCredentials
      ? this.open(route.encryptedCredentials, route.providerCode)
      : undefined;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<ProviderResult>((resolve) => {
      timer = setTimeout(
        () => resolve({ outcome: 'UNKNOWN', errorClass: 'TIMEOUT' }),
        this.timeoutMs,
      );
    });
    try {
      return await Promise.race([adapter.send(message, credentials), timeout]);
    } catch (error) {
      // An adapter that throws gave no verdict, so the message may have gone out.
      return {
        outcome: 'UNKNOWN',
        errorClass: error instanceof Error ? error.name : 'ERROR',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
