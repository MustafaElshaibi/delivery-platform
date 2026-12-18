import Stripe from 'stripe';
import type { WebhookEventAdapter } from '../../application/webhook-adapter.port.js';
import type { ParsedWebhookEvent, SignatureCheck } from '../../domain/webhook-event.js';
import {
  WEBHOOK_TOLERANCE_MAX_SECONDS,
  WEBHOOK_TOLERANCE_MIN_SECONDS,
} from '../webhook-signing.js';
import { mapStripeEvent, parseStripeEvent } from './stripe-events.js';

/**
 * The official SDK's signature check over the exact raw bytes. The SDK's error messages can
 * describe the secret (length, last characters) and the body, so they never leave this function.
 * The SDK only refuses OLD timestamps and treats a tolerance of 0 as "no check", so the bound and
 * the future side are enforced here.
 */
export function verifyStripeSignature(input: {
  rawBody: Buffer;
  signatureHeader: string;
  secret: string;
  toleranceSeconds: number;
  nowSeconds?: number;
}): SignatureCheck {
  const { toleranceSeconds, signatureHeader } = input;
  if (
    !Number.isInteger(toleranceSeconds) ||
    toleranceSeconds < WEBHOOK_TOLERANCE_MIN_SECONDS ||
    toleranceSeconds > WEBHOOK_TOLERANCE_MAX_SECONDS ||
    !input.secret
  ) {
    return 'INVALID';
  }
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  try {
    Stripe.webhooks.constructEvent(
      input.rawBody,
      signatureHeader,
      input.secret,
      toleranceSeconds,
      undefined,
      now * 1000,
    );
  } catch (error) {
    if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
      return error.message.startsWith('Timestamp outside') ? 'OUTSIDE_TOLERANCE' : 'INVALID';
    }
    // Thrown only AFTER the signature passed: the signed body is not a readable event.
    if (!(error instanceof SyntaxError)) return 'INVALID';
  }
  const timestamp = Number.parseInt(
    signatureHeader
      .split(',')
      .filter((part) => part.startsWith('t='))
      .at(-1)
      ?.slice(2) ?? '',
    10,
  );
  return timestamp - now > toleranceSeconds ? 'OUTSIDE_TOLERANCE' : 'VALID';
}

/** Stripe's scheme and event shapes behind the S3 inbox. Test mode only (D-018a). */
export class StripeWebhookAdapter implements WebhookEventAdapter {
  readonly providerKey = 'stripe';
  readonly signatureHeader = 'stripe-signature';
  readonly testModeOnly = true;

  verify(input: Parameters<typeof verifyStripeSignature>[0]): SignatureCheck {
    return verifyStripeSignature(input);
  }

  parse(rawBody: Buffer): ParsedWebhookEvent | null {
    return parseStripeEvent(rawBody);
  }

  toObservation = mapStripeEvent;
}
