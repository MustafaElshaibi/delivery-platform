/**
 * Pure Stripe event parsing and mapping (ADR-0036 §10 S2, docs/payment-lifecycle.md). No SDK, no
 * I/O: the signature is checked elsewhere (`stripe-webhook.adapter.ts`). Only an allow-listed
 * projection leaves this file, so card data, names, emails and addresses are never stored.
 */
import type { MappedWebhook } from '../../application/webhook-adapter.port.js';
import {
  type ParsedWebhookEvent,
  projectAllowed,
  type WebhookProjection,
} from '../../domain/webhook-event.js';
import { fromStripeAmount } from '../../domain/stripe-rules.js';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
/** An expandable reference: the id, whether or not Stripe expanded the object. */
const ref = (v: unknown): string | undefined => text(v) ?? text(obj(v).id);

const REFUND_EVENTS = new Set([
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.refund.updated',
]);

function money(amount: unknown, currency: unknown): { amountMinor?: string; currency?: string } {
  const code = text(currency)?.toUpperCase();
  if (!code) return {};
  const minor = typeof amount === 'number' ? fromStripeAmount(amount, code) : null;
  // An unsupported currency or unreadable amount stays absent: the apply records a case.
  return { currency: code, ...(minor !== null ? { amountMinor: minor.toString() } : {}) };
}

function metadataIds(o: Obj) {
  const m = obj(o.metadata);
  return {
    attemptId: text(m.attempt_id),
    paymentId: text(m.payment_id),
    orderId: text(m.order_id),
    marketId: text(m.market_id),
  };
}

/** The fields this platform may keep from one event's `data.object`. */
function candidate(type: string, o: Obj): Obj {
  const objectId = text(o.id);
  if (type.startsWith('checkout.session.')) {
    return {
      objectId,
      sessionRef: objectId,
      paymentRef: ref(o.payment_intent),
      status: text(o.payment_status),
      ...money(o.amount_total, o.currency),
      ...metadataIds(o),
    };
  }
  if (type.startsWith('payment_intent.')) {
    return {
      objectId,
      paymentRef: objectId,
      status: text(o.status),
      ...money(o.amount_received, o.currency),
      failureCode: text(obj(o.last_payment_error).code) ?? text(o.cancellation_reason),
      ...metadataIds(o),
    };
  }
  if (REFUND_EVENTS.has(type)) {
    return {
      objectId,
      refundRef: objectId,
      paymentRef: ref(o.payment_intent),
      status: text(o.status),
      ...money(o.amount, o.currency),
      failureCode: text(o.failure_reason),
      refundId: text(obj(o.metadata).refund_id),
      ...metadataIds(o),
    };
  }
  if (type === 'charge.refunded') {
    return {
      objectId,
      paymentRef: ref(o.payment_intent),
      status: text(o.status),
      ...money(o.amount_refunded, o.currency),
      ...metadataIds(o),
    };
  }
  return { objectId };
}

/**
 * Null only for something that is not a Stripe event at all. An unknown event type still parses
 * (and is stored, then IGNORED), so Stripe gets a 2xx and does not retry it.
 */
export function parseStripeEvent(rawBody: Buffer): ParsedWebhookEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
  const e = obj(json);
  const id = text(e.id);
  const type = text(e.type);
  if (!id || !type || typeof e.livemode !== 'boolean') return null;
  const created = typeof e.created === 'number' ? new Date(e.created * 1000) : null;
  return {
    eventId: id,
    eventType: type,
    livemode: e.livemode,
    accountRef: text(e.account) ?? null,
    createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
    projection: projectAllowed(candidate(type, obj(obj(e.data).object))),
  };
}

const REFUND_STATUS = {
  succeeded: 'SUCCEEDED',
  pending: 'PENDING',
  requires_action: 'PENDING',
  failed: 'FAILED',
  canceled: 'FAILED',
} as const;

export function mapStripeEvent(event: {
  eventType: string;
  livemode: boolean;
  accountRef: string | null;
  projection: WebhookProjection;
}): MappedWebhook {
  const p = event.projection;
  const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
  const amount = str('amountMinor');
  const amountMinor = amount && /^[0-9]{1,18}$/.test(amount) ? BigInt(amount) : undefined;
  const currency = str('currency');
  const failureCode = str('failureCode');
  const attemptId = str('attemptId');
  const sessionRef = str('sessionRef');
  const paymentRef = str('paymentRef');
  const match = {
    ...(attemptId ? { attemptId } : {}),
    ...(sessionRef ? { providerSessionRef: sessionRef } : {}),
    ...(paymentRef ? { providerPaymentRef: paymentRef } : {}),
  };
  // The session AND the PaymentIntent reference: two events about one capture must be recognised
  // as the same payment, not reported as a second one.
  const refs = {
    ...(sessionRef ? { providerSessionRef: sessionRef } : {}),
    ...(paymentRef ? { providerPaymentRef: paymentRef } : {}),
  };
  const captured = (): MappedWebhook => ({
    kind: 'OBSERVATION',
    match,
    observation: {
      kind: 'CAPTURED',
      ...refs,
      ...(amountMinor !== undefined ? { amountMinor } : {}),
      ...(currency ? { currency } : {}),
      metadata: {
        ...(attemptId ? { attemptId } : {}),
        ...(str('paymentId') ? { paymentId: str('paymentId')! } : {}),
        ...(str('orderId') ? { orderId: str('orderId')! } : {}),
        ...(str('marketId') ? { marketId: str('marketId')! } : {}),
      },
      livemode: event.livemode,
      account: event.accountRef,
    },
  });

  if (REFUND_EVENTS.has(event.eventType)) {
    const status = str('status') as keyof typeof REFUND_STATUS | undefined;
    if (!status || !Object.hasOwn(REFUND_STATUS, status)) return { kind: 'IGNORED' };
    const refundId = str('refundId');
    const refundRef = str('refundRef');
    return {
      kind: 'REFUND',
      match: {
        ...(refundId ? { refundId } : {}),
        ...(refundRef ? { providerRefundRef: refundRef } : {}),
      },
      observation: {
        kind: REFUND_STATUS[status],
        ...(refundRef ? { providerRefundRef: refundRef } : {}),
        ...(amountMinor !== undefined ? { amountMinor } : {}),
        ...(currency ? { currency } : {}),
        livemode: event.livemode,
        ...(failureCode ? { failureCode } : {}),
      },
    };
  }

  switch (event.eventType) {
    case 'checkout.session.completed':
      if (str('status') === 'paid') return captured();
      if (str('status') === 'unpaid') {
        return { kind: 'OBSERVATION', match, observation: { kind: 'PENDING', ...refs } };
      }
      return { kind: 'IGNORED' };
    case 'payment_intent.succeeded':
      return captured();
    case 'checkout.session.expired':
      return { kind: 'OBSERVATION', match, observation: { kind: 'EXPIRED', ...refs } };
    // `payment_intent.canceled` is evidence only: `checkout.session.expired` is the authoritative
    // end of a hosted session, and an expired-then-canceled sequence would open a STATE_CONFLICT.
    // `payment_intent.payment_failed` fires on every decline inside a still-open hosted session,
    // which does not end the attempt (ADR-0036 §12). `charge.refunded` names no single refund of
    // ours; the `refund.*` events do. Both are stored as evidence only.
    default:
      return { kind: 'IGNORED' };
  }
}
