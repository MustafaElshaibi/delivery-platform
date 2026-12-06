import { Inject, Injectable, Optional } from '@nestjs/common';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { PinoLogger } from 'nestjs-pino';
import { decryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  selectChain,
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
    @Optional() @Inject(PROVIDER_TIMEOUT_MS) private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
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
    for (const route of await this.chainFor(message)) {
      const adapter = this.usableAdapter(route.adapter, message);
      if (!adapter) continue;
      const startedAt = Date.now();
      const result = await this.attempt(adapter, message, route.encryptedCredentials);
      await this.prisma.messageDeliveryAttempt.create({
        data: {
          referenceId: message.referenceId,
          channel: message.channel,
          providerCode: route.providerCode,
          adapter: route.adapter,
          outcome: result.outcome,
          errorClass: result.errorClass?.slice(0, 64) ?? null,
          latencyMs: Date.now() - startedAt,
        },
      });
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

  private usableAdapter(key: string, message: OutboundMessage): ProviderAdapter | undefined {
    const adapter = this.adapters.find((a) => a.key === key);
    if (!adapter?.channels.includes(message.channel)) return undefined;
    if (adapter.developmentOnly && this.env.NODE_ENV === 'production') return undefined;
    return adapter;
  }

  private async chainFor(message: OutboundMessage): Promise<RouteEntry[]> {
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
    const country =
      message.channel === 'SMS' ? parsePhoneNumberFromString(message.target)?.country : undefined;
    return selectChain(
      rows.map((r) => ({
        providerCode: r.provider.code,
        adapter: r.provider.adapter,
        country: r.country,
        priority: r.priority,
        encryptedCredentials: r.provider.encryptedCredentials,
      })),
      country,
    );
  }

  private open(sealed: string): Record<string, string> | undefined {
    const key = this.env.COMMUNICATION_CREDENTIALS_KEY;
    if (!key) return undefined;
    try {
      return JSON.parse(decryptSecret(key, sealed)) as Record<string, string>;
    } catch {
      return undefined; // wrong or rotated key: the adapter reports missing credentials
    }
  }

  private async attempt(
    adapter: ProviderAdapter,
    message: OutboundMessage,
    sealed?: string | null,
  ): Promise<ProviderResult> {
    const credentials = sealed ? this.open(sealed) : undefined;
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
