import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { ApiError } from '../../../platform/http/api-error.js';
import { ErrorCode } from '../../../platform/http/error-codes.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { PAYOUT_WEBHOOK_AGGREGATE, PAYOUT_WEBHOOK_RECEIVED } from '../domain/payout-events.js';
import type { PayoutProviderOutcome, PayoutWebhookEvent } from '../domain/payout-provider.js';
import { PayoutProviderAccountService } from './payout-provider-account.service.js';
import type { ConfiguredPayoutProvider } from './payout-provider.token.js';
import { PAYOUT_PROVIDER } from './payout-provider.token.js';

/** The one answer for every refusal: no detail tells a caller which check failed. */
const rejected = () =>
  new ApiError(400, ErrorCode.VALIDATION_FAILED, 'The webhook was not accepted.');
const unknownProvider = () => new ApiError(404, ErrorCode.NOT_FOUND, 'Not found.');

const refusals = metrics
  .getMeter('delivery-platform')
  .createCounter('settlement.payout_webhook.refused', {
    description: 'Payout webhooks refused before storage, by reason class',
  });

export type PayoutWebhookRefusal =
  | 'UNKNOWN_PROVIDER'
  | 'NO_BODY'
  | 'TOO_LARGE'
  | 'NO_SIGNATURE'
  | 'NO_SECRET'
  | 'BAD_SIGNATURE'
  | 'OUTSIDE_TOLERANCE'
  | 'ENVIRONMENT_MISMATCH';

/** What is stored of an event: ids and money only, never the raw body. JSON-safe (no bigint). */
export interface StoredPayoutEvent {
  payoutKey?: string;
  providerRef?: string;
  outcome?: {
    kind: string;
    providerRef?: string;
    code?: string;
    amountMinor?: string;
    currency?: string;
    feeMinor?: string;
  };
}

export function storedOf(event: PayoutWebhookEvent): StoredPayoutEvent {
  const o = event.outcome;
  return {
    ...(event.payoutKey ? { payoutKey: event.payoutKey } : {}),
    ...(event.providerRef ? { providerRef: event.providerRef } : {}),
    ...(o
      ? {
          outcome: {
            kind: o.kind,
            ...('providerRef' in o && o.providerRef ? { providerRef: o.providerRef } : {}),
            ...('code' in o ? { code: o.code } : {}),
            ...(o.kind === 'SUCCEEDED'
              ? {
                  amountMinor: o.amountMinor.toString(),
                  currency: o.currency,
                  ...(o.feeMinor ? { feeMinor: o.feeMinor.toString() } : {}),
                }
              : {}),
          },
        }
      : {}),
  };
}

export function outcomeOf(stored: StoredPayoutEvent): PayoutProviderOutcome | undefined {
  const o = stored.outcome;
  if (!o) return undefined;
  switch (o.kind) {
    case 'ACCEPTED':
      return o.providerRef ? { kind: 'ACCEPTED', providerRef: o.providerRef } : undefined;
    case 'SUCCEEDED':
      return o.providerRef && o.amountMinor && o.currency
        ? {
            kind: 'SUCCEEDED',
            providerRef: o.providerRef,
            amountMinor: BigInt(o.amountMinor),
            currency: o.currency,
            ...(o.feeMinor ? { feeMinor: BigInt(o.feeMinor) } : {}),
          }
        : undefined;
    case 'FAILED':
      return { kind: 'FAILED', code: o.code ?? 'FAILED', providerRef: o.providerRef };
    case 'RETURNED':
      return { kind: 'RETURNED', providerRef: o.providerRef };
    case 'UNKNOWN':
      return { kind: 'UNKNOWN', code: o.code ?? 'UNREADABLE', providerRef: o.providerRef };
    default:
      return undefined;
  }
}

/**
 * The verified, durable payout webhook inbox (the ADR-0036 S3 pattern for payouts). Nothing is
 * acknowledged until the event row and its outbox row are committed together. The signature over
 * the exact raw bytes is checked first by the configured provider's adapter; nothing about a
 * refused request is stored. A duplicate delivery of a provider event id stores nothing twice.
 */
@Injectable()
export class PayoutWebhookInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
    private readonly logger: PinoLogger,
    private readonly accounts: PayoutProviderAccountService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Optional() @Inject(PAYOUT_PROVIDER) private readonly provider: ConfiguredPayoutProvider = null,
  ) {
    this.logger.setContext(PayoutWebhookInboxService.name);
  }

  /** Returns `new` when stored and `duplicate` when the provider already delivered the event. */
  async receive(input: {
    providerKey: string;
    rawBody: Buffer | undefined;
    signatureOf: (headerName: string) => string | undefined;
    nowSeconds?: number;
  }): Promise<'new' | 'duplicate'> {
    const refuse = (reason: PayoutWebhookRefusal, status: ApiError): never => {
      // Provider key and reason class only: never the header or the body.
      refusals.add(1, { reason });
      this.logger.warn({ reason }, 'Payout webhook refused');
      throw status;
    };
    const adapter = this.provider;
    if (!adapter || adapter.key !== input.providerKey || !adapter.capabilities.verifyWebhook) {
      return refuse('UNKNOWN_PROVIDER', unknownProvider());
    }
    const raw = input.rawBody;
    if (!raw || raw.length === 0) return refuse('NO_BODY', rejected());
    if (raw.length > this.env.PAYMENT_WEBHOOK_MAX_BYTES) {
      return refuse(
        'TOO_LARGE',
        new ApiError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'The webhook body is too large.'),
      );
    }
    const header = input.signatureOf(adapter.signatureHeader);
    if (!header) return refuse('NO_SIGNATURE', rejected());
    const settings = await this.policies.require('payments.webhooks', {});
    const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    const secrets = await this.accounts.webhookSecrets(adapter.key, new Date(nowSeconds * 1000));
    if (secrets.length === 0) return refuse('NO_SECRET', rejected());
    const verified = adapter.verifyWebhook({
      rawBody: raw,
      signatureHeader: header,
      secrets,
      toleranceSeconds: settings.toleranceSeconds,
      nowSeconds: input.nowSeconds,
    });
    if (verified.kind === 'OUTSIDE_TOLERANCE') return refuse('OUTSIDE_TOLERANCE', rejected());
    if (verified.kind !== 'VERIFIED') return refuse('BAD_SIGNATURE', rejected());
    const event = verified.event;
    // A test-mode event never reaches a production deployment and the reverse (F15).
    if (event.livemode !== (this.env.NODE_ENV === 'production')) {
      return refuse('ENVIRONMENT_MISMATCH', rejected());
    }

    const sha256 = createHash('sha256').update(raw).digest('hex');
    const payload = JSON.stringify({ type: event.eventType, ...storedOf(event) });
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO payout_webhook_events
          (id, provider_key, provider_event_id, event_type, livemode, provider_created_at,
           payload, payload_sha256)
        VALUES (uuidv7(), ${adapter.key}, ${event.eventId}, ${event.eventType}, ${event.livemode},
                ${event.createdAt}::timestamptz, ${payload}::jsonb, ${sha256})
        ON CONFLICT (provider_key, provider_event_id) DO NOTHING
        RETURNING id`;
      const row = inserted[0];
      if (!row) return 'duplicate' as const;
      await this.outbox.append(tx, {
        eventType: PAYOUT_WEBHOOK_RECEIVED,
        aggregateType: PAYOUT_WEBHOOK_AGGREGATE,
        aggregateId: row.id,
        payload: { webhookEventId: row.id },
      });
      return 'new' as const;
    });
  }
}
