import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { PinoLogger } from 'nestjs-pino';
import { keyRing } from '../../../common/security/key-rings.js';
import { decryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { ApiError } from '../../../platform/http/api-error.js';
import { ErrorCode } from '../../../platform/http/error-codes.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { reportUnreadableSecret } from '../../../platform/observability/secret-metrics.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { WebhookVerifierRegistry } from './webhook-verifier.registry.js';

export const WEBHOOK_EVENT_AGGREGATE = 'payment_webhook_event';
export const WEBHOOK_RECEIVED_EVENT = 'payment.webhook_received';

/** The one answer for every refusal: no detail tells a caller which check failed. */
const rejected = () =>
  new ApiError(400, ErrorCode.VALIDATION_FAILED, 'The webhook was not accepted.');
const unknownConfig = () => new ApiError(404, ErrorCode.NOT_FOUND, 'Not found.');

const refusals = metrics.getMeter('delivery-platform').createCounter('payments.webhook.refused', {
  description: 'Payment webhooks refused before storage, by reason class',
});

export type WebhookRefusal =
  | 'UNKNOWN_CONFIG'
  | 'NO_ADAPTER'
  | 'NO_BODY'
  | 'TOO_LARGE'
  | 'NO_SECRET'
  | 'NO_SIGNATURE'
  | 'BAD_SIGNATURE'
  | 'OUTSIDE_TOLERANCE'
  | 'UNPARSEABLE'
  | 'ENVIRONMENT_MISMATCH'
  | 'ACCOUNT_MISMATCH';

/**
 * The verified, durable inbox (ADR-0036 §5.1, T-PAYMENT-003). Nothing is acknowledged until the
 * event row and its outbox row are committed together. Only PostgreSQL is needed (F18). The
 * body is never trusted before the signature over its exact bytes is verified; nothing about a
 * refused request is stored.
 */
@Injectable()
export class WebhookInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adapters: WebhookVerifierRegistry,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
    private readonly logger: PinoLogger,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {
    this.logger.setContext(WebhookInboxService.name);
  }

  /** Returns `new` when stored and `duplicate` when the provider already delivered the event. */
  async receive(input: {
    providerKey: string;
    configId: string;
    rawBody: Buffer | undefined;
    signatureOf: (headerName: string) => string | undefined;
  }): Promise<'new' | 'duplicate'> {
    const refuse = (reason: WebhookRefusal, status: ApiError): never => {
      // Config id and reason class only: never the header, the body or the secret.
      refusals.add(1, { reason, provider: input.providerKey.slice(0, 32) });
      this.logger.warn({ configId: input.configId, reason }, 'Payment webhook refused');
      throw status;
    };

    const config = await this.prisma.paymentProviderConfig.findUnique({
      where: { id: input.configId },
      select: {
        id: true,
        providerKey: true,
        mode: true,
        encryptedCredentials: true,
      },
    });
    // A disabled config is still served (DC-004): existing payments must keep settling.
    if (!config || config.providerKey !== input.providerKey) {
      return refuse('UNKNOWN_CONFIG', unknownConfig());
    }
    const adapter = this.adapters.get(config.providerKey);
    if (!adapter) return refuse('NO_ADAPTER', unknownConfig());

    const raw = input.rawBody;
    if (!raw || raw.length === 0) return refuse('NO_BODY', rejected());
    if (raw.length > this.env.PAYMENT_WEBHOOK_MAX_BYTES) {
      return refuse(
        'TOO_LARGE',
        new ApiError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'The webhook body is too large.'),
      );
    }

    const credentials = this.credentials(config);
    if (!credentials.secret) return refuse('NO_SECRET', rejected());
    const header = input.signatureOf(adapter.signatureHeader);
    if (!header) return refuse('NO_SIGNATURE', rejected());

    const settings = await this.policies.require('payments.webhooks', {});
    const check = adapter.verify({
      rawBody: raw,
      signatureHeader: header,
      secret: credentials.secret,
      toleranceSeconds: settings.toleranceSeconds,
    });
    if (check === 'INVALID') return refuse('BAD_SIGNATURE', rejected());
    if (check === 'OUTSIDE_TOLERANCE') return refuse('OUTSIDE_TOLERANCE', rejected());

    const event = adapter.parse(raw);
    if (!event) return refuse('UNPARSEABLE', rejected());

    // A PRODUCTION config cannot receive events outside a production deployment, and the event's
    // livemode must match the config (F15). Both are invariants, not policy.
    const production = config.mode === 'PRODUCTION';
    if (
      (production && (adapter.testModeOnly || this.env.NODE_ENV !== 'production')) ||
      event.livemode !== production
    ) {
      return refuse('ENVIRONMENT_MISMATCH', rejected());
    }
    if (credentials.expectedAccountRef && event.accountRef !== credentials.expectedAccountRef) {
      return refuse('ACCOUNT_MISMATCH', rejected());
    }

    const sha256 = createHash('sha256').update(raw).digest('hex');
    const payload = JSON.stringify(event.projection);
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO payment_webhook_events
          (id, provider_config_id, provider_key, provider_event_id, event_type, livemode,
           provider_account_ref, provider_created_at, payload, payload_sha256)
        VALUES (uuidv7(), ${config.id}::uuid, ${config.providerKey}, ${event.eventId},
                ${event.eventType}, ${event.livemode}, ${event.accountRef},
                ${event.createdAt}::timestamptz, ${payload}::jsonb, ${sha256})
        ON CONFLICT (provider_config_id, provider_event_id) DO NOTHING
        RETURNING id`;
      const row = inserted[0];
      if (!row) return 'duplicate' as const;
      await this.outbox.append(tx, {
        eventType: WEBHOOK_RECEIVED_EVENT,
        aggregateType: WEBHOOK_EVENT_AGGREGATE,
        aggregateId: row.id,
        payload: { webhookEventId: row.id },
      });
      return 'new' as const;
    });
  }

  private credentials(config: {
    id: string;
    providerKey: string;
    encryptedCredentials: string | null;
  }): { secret?: string; expectedAccountRef?: string } {
    const sealed = config.encryptedCredentials;
    if (!sealed) return {};
    const ring = keyRing(this.env, 'communication-credentials');
    const unreadable = (error?: unknown) => {
      const location = { rowId: config.id, provider: config.providerKey };
      reportUnreadableSecret(this.logger, 'communication-credentials', location, error);
      return {};
    };
    if (!ring) return unreadable();
    try {
      const parsed = JSON.parse(decryptSecret(ring, sealed)) as Record<string, unknown>;
      const secret = parsed.webhookSigningSecret;
      const account = parsed.expectedAccountRef;
      return {
        ...(typeof secret === 'string' && secret ? { secret } : {}),
        ...(typeof account === 'string' && account ? { expectedAccountRef: account } : {}),
      };
    } catch (error) {
      return unreadable(error);
    }
  }
}
