import { Inject, Injectable } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { ProviderAdapter, Receipt } from '../domain/delivery.js';
import { PROVIDER_ADAPTERS } from './message-router.js';
import { messageRef, openCredentials, receiptUrl } from './provider-account.js';

const meter = metrics.getMeter('delivery-platform');
const received = meter.createCounter('communications.receipts');
const refused = meter.createCounter('communications.receipts.refused');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Account {
  code: string;
  adapter: ProviderAdapter;
  url: string;
  credentials: Record<string, string>;
}

/**
 * Providers' delivery receipts (ADR-0026). A receipt only records what became of a message: it
 * never touches a verification challenge, sends nothing and changes no routing. Every reason to
 * refuse looks the same to the caller.
 */
@Injectable()
export class DeliveryReceiptsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(PROVIDER_ADAPTERS) private readonly adapters: readonly ProviderAdapter[],
    private readonly logger: PinoLogger,
  ) {}

  /** False: refused (unknown account, no way to verify, or a bad signature). */
  async receive(
    providerId: string,
    request: { header: (name: string) => string | undefined; rawBody: Buffer },
  ): Promise<boolean> {
    const account = await this.account(providerId);
    const receipts = account?.adapter.receipts?.read(
      { ...request, url: account.url, now: new Date() },
      account.credentials,
    );
    if (!account || !receipts) {
      refused.add(1, { reason: account ? 'signature' : 'account' });
      return false;
    }
    for (const receipt of receipts) await this.record(account.code, receipt);
    return true;
  }

  async handshake(providerId: string, query: Record<string, unknown>): Promise<string | null> {
    const account = await this.account(providerId);
    const answer = account?.adapter.receipts?.handshake?.(query, account.credentials) ?? null;
    if (answer === null) refused.add(1, { reason: account ? 'signature' : 'account' });
    return answer;
  }

  private async account(providerId: string): Promise<Account | undefined> {
    const url = receiptUrl(this.env, providerId);
    if (!url || !UUID.test(providerId)) return undefined;
    // A disabled provider still reports on what it sent before.
    const provider = await this.prisma.messageProvider.findUnique({ where: { id: providerId } });
    if (!provider?.encryptedCredentials) return undefined;
    const adapter = this.adapters.find((a) => a.key === provider.adapter);
    if (!adapter?.receipts) return undefined;
    const credentials = openCredentials(
      this.env,
      this.logger,
      provider.encryptedCredentials,
      provider.code,
    );
    return credentials && { code: provider.code, adapter, url, credentials };
  }

  /**
   * One row per message, so duplicates and concurrent deliveries meet on it. A state only moves
   * forward (UNKNOWN, ACCEPTED, then DELIVERED or FAILED, which are final); the first price stays.
   */
  private async record(providerCode: string, receipt: Receipt): Promise<void> {
    const hash = messageRef(receipt.providerMessageId);
    const amount = receipt.price?.amount ?? null;
    const currency = receipt.price?.currency ?? null;
    const changed = await this.prisma.$executeRaw`
      INSERT INTO message_delivery_receipts AS r
        (provider_code, provider_message_hash, state, price_amount, price_currency)
      VALUES (${providerCode}, ${hash}, ${receipt.state}::"MessageDeliveryState",
              ${amount}, ${currency})
      ON CONFLICT (provider_code, provider_message_hash) DO UPDATE SET
        state = CASE
          WHEN r.state IN ('DELIVERED', 'FAILED') THEN r.state
          WHEN EXCLUDED.state IN ('DELIVERED', 'FAILED') THEN EXCLUDED.state
          WHEN r.state = 'ACCEPTED' THEN r.state
          ELSE EXCLUDED.state
        END,
        price_amount = COALESCE(r.price_amount, EXCLUDED.price_amount),
        price_currency = CASE WHEN r.price_amount IS NULL
          THEN EXCLUDED.price_currency ELSE r.price_currency END,
        updated_at = now()
      WHERE (r.state = 'UNKNOWN' AND EXCLUDED.state <> 'UNKNOWN')
         OR (r.state = 'ACCEPTED' AND EXCLUDED.state IN ('DELIVERED', 'FAILED'))
         OR (r.price_amount IS NULL AND EXCLUDED.price_amount IS NOT NULL)`;
    received.add(1, {
      provider: providerCode,
      state: receipt.state,
      result: changed ? 'applied' : 'unchanged',
    });
  }
}
