import { paymentIdempotencyKey, type PaymentMutation } from '../../domain/payment-provider.js';
import { StripeGatewayStub } from './stripe-gateway.stub.js';
import { StripePaymentAdapter } from './stripe-payment.adapter.js';

const NOW = new Date('2026-12-11T10:00:00Z');
const KEY = 'sk_test_unit_secret_key_value';

function build(
  stub = new StripeGatewayStub(),
  options: {
    key?: string | null;
    nodeEnv?: string;
    productionEnabled?: boolean;
    now?: () => Date;
  } = {},
) {
  const keys: string[] = [];
  const adapter = new StripePaymentAdapter(
    {
      secretKey: async () => (options.key === undefined ? KEY : options.key),
      webhookSigningSecret: async () => null,
    },
    (k) => {
      keys.push(k);
      return stub;
    },
    {
      nodeEnv: options.nodeEnv ?? 'test',
      productionEnabled: options.productionEnabled ?? false,
      now: options.now ?? (() => NOW),
    },
  );
  return { adapter, stub, keys };
}

function request(attemptId = 'att-1', overrides: Partial<PaymentMutation> = {}): PaymentMutation {
  return {
    attemptId,
    idempotencyKey: paymentIdempotencyKey(attemptId),
    paymentId: 'pay-1',
    marketId: 'mkt-1',
    orderId: 'ord-1',
    money: { amountMinor: 2500n, currency: 'USD' },
    returnUrls: { success: 'https://app.test/ok', cancel: 'https://app.test/no' },
    expiresAt: new Date(NOW.getTime() + 2 * 3600_000),
    ...overrides,
  };
}

async function open(adapter: StripePaymentAdapter, attemptId = 'att-1') {
  const out = await adapter.initiate(request(attemptId));
  if (out.kind !== 'REQUIRES_ACTION') throw new Error(`unexpected ${out.kind}`);
  return out;
}

describe('StripePaymentAdapter', () => {
  it('declares test-mode-only capabilities; refunds and webhook verification on', () => {
    const { adapter } = build();
    expect(adapter.key).toBe('stripe');
    expect(adapter.testModeOnly).toBe(true);
    expect(adapter.developmentOnly).toBe(false);
    expect(adapter.capabilities).toMatchObject({
      initiate: true,
      status: true,
      reconcile: true,
      refundFull: true,
      refundPartial: true,
      verifyWebhook: true,
    });
  });

  describe('checkConnection', () => {
    it('asks Stripe with the saved key and reads only', async () => {
      const { adapter, stub, keys } = build();
      expect(await adapter.checkConnection()).toBe('OK');
      expect(keys).toEqual([KEY]);
      expect(stub.calls).toEqual([{ op: 'balance', arg: '' }]);
    });

    it('tells a refused key from a Stripe that does not answer', async () => {
      const { adapter, stub } = build();
      stub.failNext('balance', 'authentication');
      expect(await adapter.checkConnection()).toBe('CREDENTIALS_REFUSED');
      for (const kind of ['connection', 'server', 'rate_limit', 'unknown'] as const) {
        stub.failNext('balance', kind);
        expect(await adapter.checkConnection()).toBe('UNAVAILABLE');
      }
    });

    it('calls nothing without a key, with a live key, or for a live account', async () => {
      const none = build(undefined, { key: null });
      expect(await none.adapter.checkConnection()).toBe('CREDENTIALS_MISSING');
      const live = build(undefined, { key: 'sk_live_unit_secret_key_value' });
      await expect(live.adapter.checkConnection()).rejects.toThrow('STRIPE_TEST_KEY_REQUIRED');
      expect([...none.stub.calls, ...live.stub.calls]).toEqual([]);
      const account = build();
      account.stub.livemode = true;
      await expect(account.adapter.checkConnection()).rejects.toThrow('STRIPE_LIVEMODE_MISMATCH');
    });
  });

  describe('initiate', () => {
    it('creates a hosted session with the attempt key, amount, expiry and metadata', async () => {
      const { adapter, stub } = build();
      const out = await open(adapter);
      expect(out.actionUrl).toContain('checkout.stripe.test');
      expect(out.providerSessionRef).toMatch(/^cs_test_/);
      expect(out.providerPaymentId).toBeUndefined(); // no PaymentIntent before payment
      expect(out.actionExpiresAt?.getTime()).toBe(NOW.getTime() + 2 * 3600_000);
      const session = await stub.retrieveCheckoutSession(out.providerSessionRef!);
      expect(session.amountTotal).toBe(2500);
      expect(session.currency).toBe('usd');
      expect(session.metadata).toEqual({
        attempt_id: 'att-1',
        payment_id: 'pay-1',
        order_id: 'ord-1',
        market_id: 'mkt-1',
      });
    });

    it('replaying the same key returns the same session', async () => {
      const { adapter, stub } = build();
      const a = await open(adapter);
      const b = await open(adapter);
      expect(b.providerSessionRef).toBe(a.providerSessionRef);
      expect(stub.sessionCount()).toBe(1);
    });

    it('a lost response is an error (the service records UNKNOWN); the replay finds the session', async () => {
      const { adapter, stub } = build();
      stub.failNext('create', 'connection', true);
      await expect(adapter.initiate(request())).rejects.toMatchObject({ kind: 'connection' });
      expect(stub.sessionCount()).toBe(1);
      const out = await open(adapter);
      expect(out.providerSessionRef).toBe('cs_test_1');
      expect(stub.sessionCount()).toBe(1);
    });

    // Stripe refuses a reused key whose parameters differ, and the expiry is time-based.
    it('a later replay sends the same expiry when the payment window is at the minimum', async () => {
      let now = NOW;
      const { adapter, stub } = build(new StripeGatewayStub(), { now: () => now });
      const create = request('att-1', {
        attemptCreatedAt: NOW,
        expiresAt: new Date(NOW.getTime() + 30 * 60_000),
      });
      const first = await adapter.initiate(create);
      now = new Date(NOW.getTime() + 90_000);
      expect(await adapter.initiate(create)).toEqual(first);
      expect(stub.sessionCount()).toBe(1);
      expect(first).toMatchObject({ actionExpiresAt: new Date(NOW.getTime() + 35 * 60_000) });
    });

    it('a definitive 4xx refusal is DECLINED, not an unknown outcome (A4)', async () => {
      const { adapter, stub } = build();
      stub.failNext('create', 'invalid_request');
      expect(await adapter.initiate(request())).toEqual({
        kind: 'DECLINED',
        code: 'STRIPE_REFUSED',
      });
      expect(stub.sessionCount()).toBe(0);
    });

    it.each(['server', 'rate_limit', 'authentication', 'idempotency', 'unknown'] as const)(
      'a %s error stays an error: the outcome of the create is not known',
      async (kind) => {
        const { adapter, stub } = build();
        stub.failNext('create', kind);
        await expect(adapter.initiate(request())).rejects.toMatchObject({ kind });
      },
    );

    it('a changed request under the same key is an idempotency error', async () => {
      const { adapter } = build();
      await open(adapter);
      await expect(
        adapter.initiate(request('att-1', { money: { amountMinor: 2600n, currency: 'USD' } })),
      ).rejects.toMatchObject({ kind: 'idempotency' });
    });

    it('returns UNSUPPORTED for an unverified currency or a bad three-decimal amount', async () => {
      const { adapter, stub } = build();
      expect(
        await adapter.initiate(request('a', { money: { amountMinor: 100n, currency: 'XXX' } })),
      ).toEqual({ kind: 'UNSUPPORTED' });
      expect(
        await adapter.initiate(request('b', { money: { amountMinor: 1235n, currency: 'KWD' } })),
      ).toEqual({ kind: 'UNSUPPORTED' });
      expect(stub.calls).toHaveLength(0);
    });

    it('rejects a wrong idempotency key and incomplete requests before any call', async () => {
      const { adapter, stub } = build();
      await expect(adapter.initiate(request('a', { idempotencyKey: 'x' }))).rejects.toThrow(
        'INVALID_PAYMENT_IDEMPOTENCY_KEY',
      );
      const { returnUrls: _r, ...noUrls } = request('a');
      await expect(adapter.initiate(noUrls)).rejects.toThrow('INVALID_PAYMENT_REQUEST');
      expect(stub.calls).toHaveLength(0);
    });

    it('refuses a livemode response', async () => {
      const stub = new StripeGatewayStub();
      stub.livemode = true;
      const { adapter } = build(stub);
      await expect(adapter.initiate(request())).rejects.toThrow('STRIPE_LIVEMODE_MISMATCH');
    });
  });

  describe('test-mode guards', () => {
    it('refuses a live key, a missing key, and production without the flag', async () => {
      await expect(
        build(undefined, { key: 'sk_live_abcdefghijklm' }).adapter.initiate(request()),
      ).rejects.toThrow('STRIPE_TEST_KEY_REQUIRED');
      await expect(build(undefined, { key: null }).adapter.initiate(request())).rejects.toThrow(
        'STRIPE_CREDENTIALS_MISSING',
      );
      await expect(
        build(undefined, { nodeEnv: 'production' }).adapter.initiate(request()),
      ).rejects.toThrow('STRIPE_PRODUCTION_DISABLED');
      expect(StripePaymentAdapter.registrationAllowed('production', false)).toBe(false);
      expect(StripePaymentAdapter.registrationAllowed('production', true)).toBe(true);
      expect(StripePaymentAdapter.registrationAllowed('development', false)).toBe(true);
    });

    it('never puts the secret key in a thrown error', async () => {
      const { adapter, stub } = build();
      stub.failNext('create', 'authentication');
      const error = await adapter.initiate(request()).catch((e: Error) => e);
      expect(String((error as Error).message)).not.toContain(KEY);
    });
  });

  describe('status', () => {
    it('open session → REQUIRES_ACTION; a decline leaves it open (no state change)', async () => {
      const { adapter } = build();
      const o = await open(adapter);
      const s = await adapter.status({
        providerPaymentId: '',
        providerSessionRef: o.providerSessionRef!,
      });
      expect(s).toMatchObject({ kind: 'REQUIRES_ACTION', actionUrl: o.actionUrl });
    });

    it('paid session → SUCCEEDED with amount, currency, metadata, livemode and fee', async () => {
      const stub = new StripeGatewayStub();
      stub.feeAmount = 105;
      const { adapter } = build(stub);
      const o = await open(adapter);
      const pi = stub.pay(o.providerSessionRef!);
      const s = await adapter.status({
        providerPaymentId: pi,
        providerSessionRef: o.providerSessionRef!,
      });
      expect(s).toEqual({
        kind: 'SUCCEEDED',
        providerPaymentId: pi,
        capture: {
          amountMinor: 2500n,
          currency: 'USD',
          livemode: false,
          account: null,
          metadata: { attemptId: 'att-1', paymentId: 'pay-1', orderId: 'ord-1', marketId: 'mkt-1' },
          fee: { amountMinor: 105n, currency: 'USD' },
        },
      });
    });

    it('reports the amount Stripe actually received, even when it differs', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      const o = await open(adapter);
      stub.pay(o.providerSessionRef!, { amountReceived: 2000 });
      const s = await adapter.status({
        providerPaymentId: '',
        providerSessionRef: o.providerSessionRef!,
      });
      expect(s).toMatchObject({ kind: 'SUCCEEDED', capture: { amountMinor: 2000n } });
    });

    it('asynchronous payment → PROCESSING; expired session → EXPIRED', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      const a = await open(adapter, 'a');
      const pi = stub.pay(a.providerSessionRef!, { asynchronous: true });
      expect(
        await adapter.status({ providerPaymentId: '', providerSessionRef: a.providerSessionRef! }),
      ).toEqual({ kind: 'PROCESSING', providerPaymentId: pi });
      const b = await open(adapter, 'b');
      stub.lapse(b.providerSessionRef!);
      expect(
        await adapter.status({ providerPaymentId: '', providerSessionRef: b.providerSessionRef! }),
      ).toEqual({ kind: 'EXPIRED' });
    });

    it('reads a PaymentIntent reference when no session is stored', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      const o = await open(adapter);
      const pi = stub.pay(o.providerSessionRef!);
      expect(await adapter.reconcile({ providerPaymentId: pi })).toMatchObject({
        kind: 'SUCCEEDED',
        providerPaymentId: pi,
      });
      expect(await adapter.status({ providerPaymentId: 'x' })).toMatchObject({ kind: 'UNKNOWN' });
    });

    it('carries a mismatching metadata through as evidence for the service to refuse', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      const o = await open(adapter);
      const pi = stub.pay(o.providerSessionRef!);
      stub.setIntentMetadata(pi, { attempt_id: 'someone-else' });
      const s = await adapter.status({
        providerPaymentId: pi,
        providerSessionRef: o.providerSessionRef!,
      });
      expect(s).toMatchObject({
        kind: 'SUCCEEDED',
        capture: { metadata: { attemptId: 'someone-else' } },
      });
    });
  });

  describe('expire', () => {
    const exp = (o: { providerSessionRef?: string }) => ({
      ...request(),
      idempotencyKey: 'expire:att-1',
      providerSessionRef: o.providerSessionRef!,
    });

    it('expires an open session', async () => {
      const { adapter } = build();
      const o = await open(adapter);
      expect(await adapter.expire(exp(o))).toEqual({ kind: 'EXPIRED' });
    });

    it('expire race: the session completed first → reports the payment, never drops it', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      const o = await open(adapter);
      stub.pay(o.providerSessionRef!);
      expect(await adapter.expire(exp(o))).toMatchObject({
        kind: 'SUCCEEDED',
        capture: { amountMinor: 2500n },
      });
    });

    it('an already expired session reports EXPIRED; a timeout stays an error', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      const o = await open(adapter);
      stub.lapse(o.providerSessionRef!);
      expect(await adapter.expire(exp(o))).toEqual({ kind: 'EXPIRED' });
      const p = await open(adapter, 'att-2');
      stub.failNext('expire', 'connection');
      await expect(
        adapter.expire({ ...exp(p), idempotencyKey: 'expire:att-2' }),
      ).rejects.toMatchObject({ kind: 'connection' });
    });
  });

  describe('findByAttempt (§12a 1)', () => {
    const since = new Date(NOW.getTime() - 3600_000);

    it('adopts the open session found by metadata', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      stub.failNext('create', 'connection', true);
      await adapter.initiate(request()).catch(() => undefined);
      const found = await adapter.findByAttempt({ attemptId: 'att-1', createdAfter: since });
      expect(found).toMatchObject({
        kind: 'FOUND',
        outcomes: [{ kind: 'REQUIRES_ACTION', providerSessionRef: 'cs_test_1' }],
      });
    });

    it('finds a paid session once, not twice (session and its PaymentIntent)', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      const o = await open(adapter);
      stub.pay(o.providerSessionRef!);
      const found = await adapter.findByAttempt({ attemptId: 'att-1', createdAfter: since });
      expect(found).toMatchObject({ kind: 'FOUND', outcomes: [{ kind: 'SUCCEEDED' }] });
      if (found.kind === 'FOUND') expect(found.outcomes).toHaveLength(1);
    });

    it('NONE only when the list is exhaustive and search worked; otherwise INCONCLUSIVE', async () => {
      const stub = new StripeGatewayStub();
      const { adapter } = build(stub);
      expect(await adapter.findByAttempt({ attemptId: 'zzz', createdAfter: since })).toEqual({
        kind: 'NONE',
      });
      stub.searchUnavailable = true;
      expect(await adapter.findByAttempt({ attemptId: 'zzz', createdAfter: since })).toEqual({
        kind: 'INCONCLUSIVE',
      });
      stub.searchUnavailable = false;
      stub.listTruncated = true;
      expect(await adapter.findByAttempt({ attemptId: 'zzz', createdAfter: since })).toEqual({
        kind: 'INCONCLUSIVE',
      });
    });
  });
});
