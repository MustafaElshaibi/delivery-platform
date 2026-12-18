import { createHmac } from 'node:crypto';
import Stripe from 'stripe';
import { StripeGatewayStub } from './stripe-gateway.stub.js';
import { mapStripeEvent, parseStripeEvent } from './stripe-events.js';
import { StripePaymentAdapter } from './stripe-payment.adapter.js';
import { StripeWebhookAdapter, verifyStripeSignature } from './stripe-webhook.adapter.js';

const SECRET = 'whsec_unit_test_secret';
const NOW = 1_800_000_000;

const sign = (payload: string, timestamp = NOW, secret = SECRET) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });

const event = (type: string, object: object, over: object = {}) =>
  JSON.stringify({
    id: 'evt_1',
    object: 'event',
    type,
    livemode: false,
    created: NOW,
    data: { object },
    ...over,
  });

const PII = {
  customer_email: 'ali@example.com',
  customer_details: { name: 'Ali Hassan', phone: '+967700000000', address: { line1: 'Street 1' } },
  billing_details: { name: 'Ali Hassan' },
  payment_method_details: { card: { last4: '4242', fingerprint: 'fp_123' } },
};
const METADATA = { attempt_id: 'att', payment_id: 'pay', order_id: 'ord', market_id: 'mkt' };

const session = (over: object = {}) => ({
  id: 'cs_test_1',
  payment_intent: 'pi_1',
  payment_status: 'paid',
  amount_total: 2500,
  currency: 'usd',
  metadata: METADATA,
  ...PII,
  ...over,
});

const map = (raw: string) => {
  const parsed = parseStripeEvent(Buffer.from(raw))!;
  return mapStripeEvent({
    eventType: parsed.eventType,
    livemode: parsed.livemode,
    accountRef: parsed.accountRef,
    projection: parsed.projection,
  });
};

describe('Stripe webhook signature', () => {
  const raw = event('checkout.session.completed', session());
  const verify = (over: Partial<Parameters<typeof verifyStripeSignature>[0]> = {}) =>
    new StripeWebhookAdapter().verify({
      rawBody: Buffer.from(raw),
      signatureHeader: sign(raw),
      secret: SECRET,
      toleranceSeconds: 300,
      nowSeconds: NOW,
      ...over,
    });

  it('accepts the SDK header and an exact HMAC over the raw bytes', () => {
    expect(verify()).toBe('VALID');
    const mac = createHmac('sha256', SECRET).update(`${NOW}.${raw}`).digest('hex');
    expect(verify({ signatureHeader: `t=${NOW},v1=${mac}` })).toBe('VALID');
    expect(verify({ signatureHeader: `t=${NOW},v1=${'0'.repeat(64)},v1=${mac}` })).toBe('VALID');
  });

  it('refuses a tampered or re-serialised body, a wrong secret and a missing header', () => {
    expect(verify({ rawBody: Buffer.from(raw.replace('2500', '2501')) })).toBe('INVALID');
    expect(verify({ rawBody: Buffer.from(JSON.stringify(JSON.parse(raw), null, 2)) })).toBe(
      'INVALID',
    );
    expect(verify({ signatureHeader: sign(raw, NOW, 'whsec_other') })).toBe('INVALID');
    expect(verify({ signatureHeader: '' })).toBe('INVALID');
    expect(verify({ signatureHeader: 'garbage' })).toBe('INVALID');
    expect(verify({ secret: '' })).toBe('INVALID');
  });

  it('refuses a timestamp outside the tolerance on both sides and an unbounded tolerance', () => {
    expect(verify({ signatureHeader: sign(raw, NOW - 300) })).toBe('VALID');
    expect(verify({ signatureHeader: sign(raw, NOW - 301) })).toBe('OUTSIDE_TOLERANCE');
    expect(verify({ signatureHeader: sign(raw, NOW + 301) })).toBe('OUTSIDE_TOLERANCE');
    for (const toleranceSeconds of [0, 59, 601, 1.5]) {
      expect(verify({ toleranceSeconds })).toBe('INVALID');
    }
  });

  it('a signed body that is not JSON verifies but does not parse', () => {
    const bad = 'not json';
    expect(verify({ rawBody: Buffer.from(bad), signatureHeader: sign(bad) })).toBe('VALID');
    expect(parseStripeEvent(Buffer.from(bad))).toBeNull();
  });
});

describe('Stripe event projection and mapping', () => {
  it('keeps only allow-listed fields: no card data and no customer PII', () => {
    const parsed = parseStripeEvent(
      Buffer.from(event('checkout.session.completed', session(), { account: 'acct_1' })),
    )!;
    expect(parsed).toMatchObject({ eventId: 'evt_1', livemode: false, accountRef: 'acct_1' });
    expect(parsed.projection).toEqual({
      objectId: 'cs_test_1',
      sessionRef: 'cs_test_1',
      paymentRef: 'pi_1',
      status: 'paid',
      amountMinor: '2500',
      currency: 'USD',
      attemptId: 'att',
      paymentId: 'pay',
      orderId: 'ord',
      marketId: 'mkt',
    });
  });

  it('checkout completed: paid is a capture, unpaid is processing; expired ends it', () => {
    expect(map(event('checkout.session.completed', session()))).toMatchObject({
      kind: 'OBSERVATION',
      match: { attemptId: 'att', providerSessionRef: 'cs_test_1', providerPaymentRef: 'pi_1' },
      observation: {
        kind: 'CAPTURED',
        amountMinor: 2500n,
        currency: 'USD',
        providerPaymentRef: 'pi_1',
        livemode: false,
        account: null,
        metadata: { attemptId: 'att', paymentId: 'pay', orderId: 'ord', marketId: 'mkt' },
      },
    });
    expect(
      map(event('checkout.session.completed', session({ payment_status: 'unpaid' }))),
    ).toMatchObject({ observation: { kind: 'PENDING' } });
    expect(map(event('checkout.session.expired', session()))).toMatchObject({
      observation: { kind: 'EXPIRED' },
    });
  });

  it('payment intents: succeeded captures; canceled and a decline are evidence only', () => {
    const intent = {
      id: 'pi_1',
      status: 'succeeded',
      amount_received: 2500,
      currency: 'usd',
      metadata: METADATA,
      ...PII,
    };
    expect(map(event('payment_intent.succeeded', intent))).toMatchObject({
      match: { providerPaymentRef: 'pi_1' },
      observation: { kind: 'CAPTURED', amountMinor: 2500n, providerPaymentRef: 'pi_1' },
    });
    expect(
      map(event('payment_intent.canceled', { ...intent, cancellation_reason: 'abandoned' })),
    ).toEqual({ kind: 'IGNORED' });
    expect(map(event('payment_intent.payment_failed', intent))).toEqual({ kind: 'IGNORED' });
  });

  it('an unsupported currency is left without an amount, so the inbox opens a case', () => {
    const mapped = map(event('checkout.session.completed', session({ currency: 'yer' })));
    expect(mapped).toMatchObject({ observation: { kind: 'CAPTURED', currency: 'YER' } });
    expect((mapped as { observation: object }).observation).not.toHaveProperty('amountMinor');
  });

  it.each([
    ['refund.updated', 'succeeded', 'SUCCEEDED'],
    ['refund.created', 'pending', 'PENDING'],
    ['refund.updated', 'requires_action', 'PENDING'],
    ['refund.failed', 'failed', 'FAILED'],
    ['charge.refund.updated', 'canceled', 'FAILED'],
  ])('%s (%s) is refund evidence: %s', (type, status, kind) => {
    const refund = {
      id: 're_1',
      status,
      amount: 500,
      currency: 'usd',
      payment_intent: 'pi_1',
      metadata: { ...METADATA, refund_id: 'ref-1' },
    };
    expect(map(event(type, refund))).toMatchObject({
      kind: 'REFUND',
      match: { refundId: 'ref-1', providerRefundRef: 're_1' },
      observation: { kind, amountMinor: 500n, currency: 'USD', livemode: false },
    });
  });

  it('charge.refunded and unknown types parse and are ignored', () => {
    const charge = { id: 'ch_1', payment_intent: 'pi_1', amount_refunded: 500, currency: 'usd' };
    expect(map(event('charge.refunded', { ...charge, ...PII }))).toEqual({ kind: 'IGNORED' });
    const unknown = event('customer.created', { id: 'cus_1', email: 'ali@example.com' });
    expect(parseStripeEvent(Buffer.from(unknown))!.projection).toEqual({ objectId: 'cus_1' });
    expect(map(unknown)).toEqual({ kind: 'IGNORED' });
  });

  it('parses nothing without an id, a type and livemode', () => {
    for (const over of [{ id: undefined }, { type: undefined }, { livemode: undefined }]) {
      expect(parseStripeEvent(Buffer.from(event('x', {}, over)))).toBeNull();
    }
  });
});

describe('StripePaymentAdapter.verifyWebhook', () => {
  const build = (options: { secret?: string | null; nodeEnv?: string } = {}) =>
    new StripePaymentAdapter(
      {
        secretKey: async () => 'sk_test_unit_secret_key_value',
        webhookSigningSecret: async () => (options.secret === undefined ? SECRET : options.secret),
      },
      () => new StripeGatewayStub(),
      {
        nodeEnv: options.nodeEnv ?? 'test',
        productionEnabled: false,
        now: () => new Date(NOW * 1000),
      },
    );
  const call = (adapter: StripePaymentAdapter, raw: string, signature = sign(raw)) =>
    adapter.verifyWebhook({ payload: Buffer.from(raw), signature });
  const raw = event('checkout.session.completed', session());

  it('verifies a signed event; the same delivery again has the same event id', async () => {
    const expected = { kind: 'VERIFIED', eventId: 'evt_1', providerPaymentId: 'pi_1' };
    expect(await call(build(), raw)).toEqual(expected);
    expect(await call(build(), raw)).toEqual(expected);
  });

  it('refuses livemode, a bad signature and a stale one', async () => {
    const live = event('checkout.session.completed', session(), { livemode: true });
    expect(await call(build(), live)).toEqual({ kind: 'INVALID' });
    expect(await call(build(), raw, 'garbage')).toEqual({ kind: 'INVALID' });
    expect(await call(build(), raw, sign(raw, NOW - 3600))).toEqual({ kind: 'INVALID' });
  });

  it('is invalid without a payment reference', async () => {
    const none = event('customer.created', { id: '' });
    expect(await call(build(), none)).toEqual({ kind: 'INVALID' });
  });

  it('is unsupported without a secret or in production without the flag', async () => {
    expect(await call(build({ secret: null }), raw)).toEqual({ kind: 'UNSUPPORTED' });
    expect(await call(build({ nodeEnv: 'production' }), raw)).toEqual({ kind: 'UNSUPPORTED' });
  });
});
