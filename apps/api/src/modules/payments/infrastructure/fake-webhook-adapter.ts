import type { MappedWebhook, WebhookEventAdapter } from '../application/webhook-adapter.port.js';
import {
  type ParsedWebhookEvent,
  projectAllowed,
  type SignatureCheck,
  type WebhookProjection,
} from '../domain/webhook-event.js';
import { verifyWebhookSignature } from './webhook-signing.js';

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const MINOR = /^[0-9]{1,18}$/;

/**
 * The fake-sandbox provider's webhook scheme (development and tests only): the shared HMAC header
 * from `webhook-signing.ts` and a small JSON event. It exists so the inbox is tested end to end
 * with signed events. A real provider ships its own `WebhookEventAdapter` and registers it here.
 */
export const FAKE_WEBHOOK_SIGNATURE_HEADER = 'x-fake-signature';

export function parseFakeEvent(rawBody: Buffer): ParsedWebhookEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const e = json as Record<string, unknown>;
  const id = text(e.id);
  const type = text(e.type);
  if (!id || !type || typeof e.livemode !== 'boolean') return null;
  const data =
    typeof e.data === 'object' && e.data !== null && !Array.isArray(e.data)
      ? (e.data as Record<string, unknown>)
      : {};
  const created = typeof e.created === 'number' ? new Date(e.created * 1000) : null;
  return {
    eventId: id,
    eventType: type,
    livemode: e.livemode,
    accountRef: text(e.account) ?? null,
    createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
    // Allow-list: everything else in the body (customer, billing, free text) is dropped here.
    projection: projectAllowed({
      objectId: text(data.object_id),
      sessionRef: text(data.session_ref),
      paymentRef: text(data.payment_ref),
      status: text(data.status),
      amountMinor: text(data.amount_minor),
      currency: text(data.currency),
      feeMinor: text(data.fee_minor),
      feeCurrency: text(data.fee_currency),
      failureCode: text(data.failure_code),
      attemptId: text(data.attempt_id),
      paymentId: text(data.payment_id),
      orderId: text(data.order_id),
      marketId: text(data.market_id),
      refundRef: text(data.refund_ref),
      refundId: text(data.refund_id),
    }),
  };
}

function mapFake(event: {
  eventType: string;
  livemode: boolean;
  accountRef: string | null;
  projection: WebhookProjection;
}): MappedWebhook {
  const p = event.projection;
  const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
  const match = {
    ...(str('attemptId') ? { attemptId: str('attemptId')! } : {}),
    ...(str('sessionRef') ? { providerSessionRef: str('sessionRef')! } : {}),
    ...(str('paymentRef') ? { providerPaymentRef: str('paymentRef')! } : {}),
  };
  const refs = {
    ...(str('sessionRef') ? { providerSessionRef: str('sessionRef')! } : {}),
    ...(str('paymentRef') ? { providerPaymentRef: str('paymentRef')! } : {}),
  };
  const metadata = {
    ...(str('attemptId') ? { attemptId: str('attemptId')! } : {}),
    ...(str('paymentId') ? { paymentId: str('paymentId')! } : {}),
    ...(str('orderId') ? { orderId: str('orderId')! } : {}),
    ...(str('marketId') ? { marketId: str('marketId')! } : {}),
  };
  const refundKinds = {
    'refund.succeeded': 'SUCCEEDED',
    'refund.failed': 'FAILED',
    'refund.pending': 'PENDING',
  } as const;
  if (event.eventType in refundKinds) {
    const amount = str('amountMinor');
    return {
      kind: 'REFUND',
      match: {
        ...(str('refundId') ? { refundId: str('refundId')! } : {}),
        ...(str('refundRef') ? { providerRefundRef: str('refundRef')! } : {}),
      },
      observation: {
        kind: refundKinds[event.eventType as keyof typeof refundKinds],
        ...(str('refundRef') ? { providerRefundRef: str('refundRef')! } : {}),
        ...(amount && MINOR.test(amount) ? { amountMinor: BigInt(amount) } : {}),
        ...(str('currency') ? { currency: str('currency')! } : {}),
        livemode: event.livemode,
        ...(str('failureCode') ? { failureCode: str('failureCode')! } : {}),
      },
    };
  }
  switch (event.eventType) {
    case 'payment.captured': {
      const amount = str('amountMinor');
      const fee = str('feeMinor');
      return {
        kind: 'OBSERVATION',
        match,
        observation: {
          kind: 'CAPTURED',
          ...refs,
          // A missing or malformed amount is passed on as absent: S1 records it as a case.
          ...(amount && MINOR.test(amount) ? { amountMinor: BigInt(amount) } : {}),
          ...(str('currency') ? { currency: str('currency')! } : {}),
          metadata,
          livemode: event.livemode,
          account: event.accountRef,
          ...(fee && MINOR.test(fee) && str('feeCurrency')
            ? { fee: { amountMinor: BigInt(fee), currency: str('feeCurrency')! } }
            : {}),
        },
      };
    }
    case 'payment.processing':
      return { kind: 'OBSERVATION', match, observation: { kind: 'PENDING', ...refs } };
    case 'payment.failed':
      return {
        kind: 'OBSERVATION',
        match,
        observation: {
          kind: 'FAILED',
          ...refs,
          ...(str('failureCode') ? { failureCode: str('failureCode')! } : {}),
        },
      };
    case 'session.expired':
      return { kind: 'OBSERVATION', match, observation: { kind: 'EXPIRED', ...refs } };
    default:
      return { kind: 'IGNORED' };
  }
}

export class FakeWebhookAdapter implements WebhookEventAdapter {
  readonly providerKey = 'fake-sandbox';
  readonly signatureHeader = FAKE_WEBHOOK_SIGNATURE_HEADER;

  verify(input: {
    rawBody: Buffer;
    signatureHeader: string;
    secret: string;
    toleranceSeconds: number;
    nowSeconds?: number;
  }): SignatureCheck {
    return verifyWebhookSignature({
      payload: input.rawBody,
      signatureHeader: input.signatureHeader,
      secret: input.secret,
      toleranceSeconds: input.toleranceSeconds,
      ...(input.nowSeconds !== undefined ? { nowSeconds: input.nowSeconds } : {}),
    });
  }

  parse(rawBody: Buffer): ParsedWebhookEvent | null {
    return parseFakeEvent(rawBody);
  }

  toObservation = mapFake;
}
