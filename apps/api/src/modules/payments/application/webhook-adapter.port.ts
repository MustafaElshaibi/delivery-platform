import type {
  ParsedWebhookEvent,
  SignatureCheck,
  WebhookMatch,
  WebhookProjection,
} from '../domain/webhook-event.js';
import type { ProviderObservation } from './online-payments.service.js';

export type MappedWebhook =
  | {
      readonly kind: 'OBSERVATION';
      readonly match: WebhookMatch;
      readonly observation: Omit<ProviderObservation, 'source' | 'providerEventId'>;
    }
  /** A well-formed event this platform does not act on (stored for evidence). */
  | { readonly kind: 'IGNORED' };

export interface WebhookEventAdapter {
  readonly providerKey: string;
  /** Name of the request header that carries the signature. */
  readonly signatureHeader: string;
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
