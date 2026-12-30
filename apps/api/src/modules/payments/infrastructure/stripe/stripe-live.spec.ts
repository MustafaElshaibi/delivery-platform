import { randomUUID } from 'node:crypto';
import {
  paymentIdempotencyKey,
  providerOperationKey,
  type PaymentMutation,
  type PaymentProviderOutcome,
} from '../../domain/payment-provider.js';
import { createStripeGateway } from './stripe-gateway.js';
import {
  assertTestAccount,
  eventually,
  liveHttpClient,
  liveStripeClient,
  liveStripeKey,
} from './stripe-live.support.js';
import { StripePaymentAdapter } from './stripe-payment.adapter.js';

/**
 * Live Stripe TEST-mode suite (T-PAYMENT-007, docs/integrations.md). Runs only when
 * STRIPE_TEST_SECRET_KEY (sk_test_…) is set; otherwise it is skipped, and must be reported as
 * skipped, never as passed. It creates small test-mode sessions, payments and refunds with random
 * ids and made-up amounts; no real money moves. The hosted page itself is not exercised.
 */
const secretKey = liveStripeKey();
const live = secretKey ? describe : describe.skip;

const ids = () => ({
  attemptId: randomUUID(),
  paymentId: randomUUID(),
  marketId: randomUUID(),
  orderId: randomUUID(),
});

function mutation(
  overrides: Partial<PaymentMutation> = {},
  money = { amountMinor: 1000n, currency: 'USD' },
): PaymentMutation {
  const base = ids();
  return {
    ...base,
    idempotencyKey: paymentIdempotencyKey(base.attemptId),
    money,
    returnUrls: { success: 'https://example.com/paid', cancel: 'https://example.com/cancelled' },
    expiresAt: new Date(Date.now() + 2 * 3600_000),
    attemptCreatedAt: new Date(),
    ...overrides,
  };
}

function expectKind<K extends PaymentProviderOutcome['kind']>(
  out: PaymentProviderOutcome,
  kind: K,
): Extract<PaymentProviderOutcome, { kind: K }> {
  expect(out).toMatchObject({ kind });
  return out as Extract<PaymentProviderOutcome, { kind: K }>;
}

/** Real network calls, some waiting for Stripe to book a fee or index a search. */
const TIMEOUT_MS = 90_000;
const slow = (name: string, fn: () => Promise<void>) => it(name, fn, TIMEOUT_MS);

live('Stripe live test mode', () => {
  const stripe = liveStripeClient(secretKey ?? 'sk_test_unused');
  const adapter = new StripePaymentAdapter(
    { secretKey: async () => secretKey, webhookSigningSecret: async () => null },
    (key) => createStripeGateway(key, { httpClient: liveHttpClient() }),
    { nodeEnv: 'test', productionEnabled: false },
  );
  const open: string[] = [];

  beforeAll(async () => {
    await assertTestAccount(stripe);
  }, TIMEOUT_MS);

  afterAll(async () => {
    for (const id of open) await stripe.checkout.sessions.expire(id).catch(() => undefined);
  });

  /** Pays with one of Stripe's published test payment methods, with our metadata. */
  async function pay(currency: string, amount: number, paymentMethod = 'pm_card_visa') {
    const ours = ids();
    const metadata = {
      attempt_id: ours.attemptId,
      payment_id: ours.paymentId,
      order_id: ours.orderId,
      market_id: ours.marketId,
    };
    const intent = await stripe.paymentIntents.create({
      amount,
      currency,
      payment_method: paymentMethod,
      allowed_payment_method_types: ['card'],
      confirm: true,
      metadata,
    });
    return { ...ours, intentId: intent.id };
  }

  const read = (intentId: string) => adapter.status({ providerPaymentId: intentId });

  const captureWithFee = (intentId: string) =>
    eventually(async () => {
      const out = await read(intentId);
      return out.kind === 'SUCCEEDED' && out.capture?.fee ? out.capture : null;
    });

  describe('hosted session', () => {
    const request = mutation();
    let sessionRef = '';

    slow('creates a card-only session in the order currency', async () => {
      const first = expectKind(await adapter.initiate(request), 'REQUIRES_ACTION');
      sessionRef = first.providerSessionRef ?? '';
      open.push(sessionRef);
      expect(sessionRef).toMatch(/^cs_test_/);
      expect(first.actionUrl).toMatch(/^https:\/\//);
      const raw = await stripe.checkout.sessions.retrieve(sessionRef);
      expect(raw).toMatchObject({
        livemode: false,
        amount_total: 1000,
        currency: 'usd',
        payment_method_types: ['card'],
        adaptive_pricing: { enabled: false },
      });
    });

    slow('replays the same key to the same session', async () => {
      const replay = await adapter.initiate(request);
      expect(replay).toMatchObject({ kind: 'REQUIRES_ACTION', providerSessionRef: sessionRef });
    });

    slow('refuses the same key with different content', async () => {
      await expect(
        adapter.initiate({ ...request, money: { amountMinor: 1100n, currency: 'USD' } }),
      ).rejects.toMatchObject({ kind: 'idempotency' });
    });

    slow('replays a minimum-window create later with the same expiry', async () => {
      const short = mutation({ expiresAt: new Date(Date.now() + 30 * 60_000) });
      const first = expectKind(await adapter.initiate(short), 'REQUIRES_ACTION');
      open.push(first.providerSessionRef ?? '');
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(await adapter.initiate(short)).toEqual(first);
    });

    slow('reads the status and finds the session by metadata', async () => {
      expectKind(
        await adapter.status({ providerPaymentId: '', providerSessionRef: sessionRef }),
        'REQUIRES_ACTION',
      );
      const createdAfter = new Date(Date.now() - 3600_000);
      const found = await adapter.findByAttempt({ attemptId: request.attemptId, createdAfter });
      expect(found).toMatchObject({
        kind: 'FOUND',
        outcomes: [{ kind: 'REQUIRES_ACTION', providerSessionRef: sessionRef }],
      });
      expect(await adapter.findByAttempt({ attemptId: randomUUID(), createdAfter })).toEqual({
        kind: 'NONE',
      });
    });

    slow('expires the unpaid session, and reports the same when it already is', async () => {
      const expire = {
        ...request,
        idempotencyKey: providerOperationKey('expire', request.attemptId),
        providerSessionRef: sessionRef,
      };
      expect(await adapter.expire(expire)).toEqual({ kind: 'EXPIRED' });
      expect(await adapter.expire({ ...expire, idempotencyKey: `again:${randomUUID()}` })).toEqual({
        kind: 'EXPIRED',
      });
      expect(
        await adapter.status({ providerPaymentId: '', providerSessionRef: sessionRef }),
      ).toEqual({ kind: 'EXPIRED' });
    });
  });

  describe('currencies and amounts', () => {
    slow('does not call Stripe for a currency outside the verified table (YER)', async () => {
      const request = mutation({}, { amountMinor: 100_000n, currency: 'YER' });
      expect(await adapter.initiate(request)).toEqual({ kind: 'UNSUPPORTED' });
    });

    slow(
      'a create Stripe refuses (below the card minimum) is DECLINED, also on replay',
      async () => {
        const request = mutation({}, { amountMinor: 10n, currency: 'USD' });
        expectKind(await adapter.initiate(request), 'DECLINED');
        expectKind(await adapter.initiate(request), 'DECLINED');
      },
    );
  });

  describe('captured payments', () => {
    slow('reads amount, currency, metadata and the processing fee of a capture', async () => {
      const paid = await pay('usd', 1234);
      const capture = await captureWithFee(paid.intentId);
      expect(capture).toMatchObject({
        amountMinor: 1234n,
        currency: 'USD',
        livemode: false,
        account: null,
        metadata: {
          attemptId: paid.attemptId,
          paymentId: paid.paymentId,
          orderId: paid.orderId,
          marketId: paid.marketId,
        },
      });
      expect(capture.fee?.currency).toBe('USD');
      expect(capture.fee?.amountMinor).toBeGreaterThan(0n);
      // Search is eventually consistent.
      await eventually(async () => {
        const found = await adapter.findByAttempt({
          attemptId: paid.attemptId,
          createdAfter: new Date(Date.now() - 3600_000),
        });
        return found.kind === 'FOUND' && found.outcomes[0]?.kind === 'SUCCEEDED' ? found : null;
      }, 80_000);
    });

    // The account settles in its own currency, so the fee of another currency comes back in it.
    slow('reports a fee in another currency than the charge as such', async () => {
      const account = await stripe.accounts.retrieveCurrent();
      const settles = (account.default_currency ?? '').toUpperCase();
      const charge = settles === 'EUR' ? 'usd' : 'eur';
      const paid = await pay(charge, 2000);
      const capture = await captureWithFee(paid.intentId);
      expect(capture).toMatchObject({ amountMinor: 2000n, currency: charge.toUpperCase() });
      expect(capture.fee?.currency).toBe(settles);
    });

    slow('does not read a declined payment as captured', async () => {
      const metadata = { attempt_id: randomUUID() };
      const error = await stripe.paymentIntents
        .create({
          amount: 1000,
          currency: 'usd',
          payment_method: 'pm_card_visa_chargeDeclined',
          allowed_payment_method_types: ['card'],
          confirm: true,
          metadata,
        })
        .then(() => null)
        .catch((e: { payment_intent?: { id: string } }) => e);
      const intentId = error?.payment_intent?.id;
      expect(intentId).toBeDefined();
      expect(await read(intentId!)).toEqual({
        kind: 'UNKNOWN',
        code: 'STRIPE_INTENT_NOT_SUCCEEDED',
      });
    });
  });

  describe('refunds', () => {
    let paid: Awaited<ReturnType<typeof pay>>;
    const money = (amountMinor: bigint) => ({ amountMinor, currency: 'USD' });
    const refundOf = (amountMinor: bigint, refundId = randomUUID()) => ({
      ...paid,
      refundId,
      providerConfigId: randomUUID(),
      idempotencyKey: providerOperationKey('refund', refundId),
      providerPaymentRef: paid.intentId,
      money: money(amountMinor),
    });

    beforeAll(async () => {
      paid = await pay('usd', 1000);
    }, TIMEOUT_MS);

    slow('refunds a part, replays it, and reads it back by reference and by metadata', async () => {
      const request = refundOf(300n);
      const first = await adapter.refund(request);
      expect(first).toMatchObject({ kind: 'SUCCEEDED', amountMinor: 300n, currency: 'USD' });
      if (first.kind !== 'SUCCEEDED') return;
      expect(await adapter.refund(request)).toEqual(first);
      const status = {
        refundId: request.refundId,
        providerPaymentRef: paid.intentId,
      };
      expect(
        await adapter.refundStatus({ ...status, providerRefundRef: first.providerRefundRef }),
      ).toEqual(first);
      expect(await adapter.refundStatus(status)).toEqual(first);
      // The same key with another amount is refused by Stripe: never read as a result.
      expect(await adapter.refund({ ...request, money: money(400n) })).toEqual({
        kind: 'UNKNOWN',
        code: 'idempotency',
      });
    });

    slow('a refund above what is left is a definitive failure', async () => {
      expect(await adapter.refund(refundOf(900n))).toMatchObject({ kind: 'FAILED' });
    });

    slow('simultaneous calls with one key make one refund; the others are unknown', async () => {
      const request = refundOf(100n);
      const results = await Promise.all([1, 2, 3, 4].map(() => adapter.refund(request)));
      // Stripe answers 409 while the first is running, or the stored answer afterwards.
      for (const r of results) expect(['SUCCEEDED', 'UNKNOWN']).toContain(r.kind);
      const list = await stripe.refunds.list({ payment_intent: paid.intentId, limit: 100 });
      expect(list.data.filter((r) => r.metadata?.['refund_id'] === request.refundId)).toHaveLength(
        1,
      );
    });

    slow('refunds the rest, and nothing after it', async () => {
      expect(await adapter.refund(refundOf(600n))).toMatchObject({
        kind: 'SUCCEEDED',
        amountMinor: 600n,
      });
      expect(await adapter.refund(refundOf(1n))).toEqual({
        kind: 'FAILED',
        code: 'charge_already_refunded',
      });
    });

    slow('knows nothing of a refund that was never made', async () => {
      const status = { refundId: randomUUID(), providerPaymentRef: paid.intentId };
      expect(await adapter.refundStatus(status)).toEqual({ kind: 'NOT_FOUND' });
      expect(
        await adapter.refundStatus({ ...status, providerRefundRef: 're_doesnotexist' }),
      ).toEqual({ kind: 'NOT_FOUND' });
    });

    slow('reads a refund that is still pending as pending', async () => {
      const pending = await pay('usd', 700, 'pm_card_pendingRefund');
      const refundId = randomUUID();
      const out = await adapter.refund({
        ...pending,
        refundId,
        providerConfigId: randomUUID(),
        idempotencyKey: providerOperationKey('refund', refundId),
        providerPaymentRef: pending.intentId,
        money: money(700n),
      });
      expect(out).toMatchObject({ kind: 'PENDING', amountMinor: 700n });
    });
  });
});
