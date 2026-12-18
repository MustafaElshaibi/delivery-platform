import type {
  ParsedWebhookEvent,
  SignatureCheck,
  WebhookMatch,
  WebhookProjection,
} from '../domain/webhook-event.js';
import type { RefundObservationKind } from '../domain/refunds.js';
import type { ProviderObservation } from './online-payments.service.js';

export type MappedWebhook =
  | {
      readonly kind: 'OBSERVATION';
      readonly match: WebhookMatch;
      readonly observation: Omit<ProviderObservation, 'source' | 'providerEventId'>;
    }
  /** What the provider says about one refund (S4); matched by our refund id or its provider reference. */
  | {
      readonly kind: 'REFUND';
      readonly match: {
        readonly refundId?: string;
        readonly providerRefundRef?: string;
      };
      readonly observation: {
        readonly kind: RefundObservationKind;
        readonly providerRefundRef?: string;
        readonly amountMinor?: bigint;
        readonly currency?: string;
        readonly livemode: boolean;
        readonly failureCode?: string;
      };
    }
  /** A well-formed event this platform does not act on (stored for evidence). */
  | { readonly kind: 'IGNORED' };

export interface WebhookEventAdapter {
  readonly providerKey: string;
  /** Name of the request header that carries the signature. */
  readonly signatureHeader: string;
  /** True: the inbox refuses PRODUCTION configs and any event that is not test mode. */
  readonly testModeOnly?: boolean;
  /** Constant-time check of the exact raw bytes. Tolerance is mandatory and already bounded. */
  verify(input: {
    rawBody: Buffer;
    signatureHeader: string;
    secret: string;
    toleranceSeconds: number;
    nowSeconds?: number;
  }): SignatureCheck;
  /** Only called after `verify` returned VALID. Null: not an event this adapter understands. */
  parse(rawBody: Buffer): ParsedWebhookEvent | null;
  /** Pure mapping from a stored projection to an observation. Never calls the provider. */
  toObservation(event: {
    eventType: string;
    livemode: boolean;
    accountRef: string | null;
    projection: WebhookProjection;
  }): MappedWebhook;
}
