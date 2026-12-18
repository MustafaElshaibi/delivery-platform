import { randomUUID } from 'node:crypto';
import { paymentIdempotencyKey } from '../../domain/payment-provider.js';
import { createStripeGateway } from './stripe-gateway.js';
import { StripePaymentAdapter } from './stripe-payment.adapter.js';

/**
 * Live Stripe TEST-mode suite (T-PAYMENT-007). Runs only when STRIPE_TEST_SECRET_KEY (sk_test_…)
 * is set; otherwise it is skipped, and must be reported as skipped, never as passed. It creates
 * unpaid hosted sessions and expires them: no money moves, even in test mode.
 */
const secretKey = process.env['STRIPE_TEST_SECRET_KEY'];
const live = secretKey?.startsWith('sk_test_') ? describe : describe.skip;

live('Stripe live test mode', () => {
  const adapter = new StripePaymentAdapter(
    { secretKey: async () => secretKey ?? null, webhookSigningSecret: async () => null },
    (key) => createStripeGateway(key),
    { nodeEnv: 'test', productionEnabled: false },
  );
  const attemptId = randomUUID();
  const request = {
    attemptId,
    idempotencyKey: paymentIdempotencyKey(attemptId),
    paymentId: randomUUID(),
    marketId: randomUUID(),
    orderId: randomUUID(),
    money: { amountMinor: 1000n, currency: 'USD' },
    returnUrls: { success: 'https://example.com/paid', cancel: 'https://example.com/cancelled' },
    expiresAt: new Date(Date.now() + 2 * 3600_000),
  };
  let sessionRef = '';

  it('creates a hosted session and replays the same key to the same session', async () => {
    const first = await adapter.initiate(request);
    expect(first.kind).toBe('REQUIRES_ACTION');
    if (first.kind !== 'REQUIRES_ACTION') return;
    sessionRef = first.providerSessionRef ?? '';
    expect(sessionRef).toMatch(/^cs_test_/);
    expect(first.actionUrl).toMatch(/^https:\/\//);
    const replay = await adapter.initiate(request);
    expect(replay).toMatchObject({ kind: 'REQUIRES_ACTION', providerSessionRef: sessionRef });
  });

  it('finds the session by metadata and reads its status', async () => {
    expect(
      await adapter.status({ providerPaymentId: '', providerSessionRef: sessionRef }),
    ).toMatchObject({
      kind: 'REQUIRES_ACTION',
    });
    const found = await adapter.findByAttempt({
      attemptId,
      createdAfter: new Date(Date.now() - 3600_000),
    });
    expect(found.kind).toBe('FOUND');
  });

  it('expires the unpaid session', async () => {
    const out = await adapter.expire({
      ...request,
      idempotencyKey: `expire:${attemptId}`,
      providerSessionRef: sessionRef,
    });
    expect(out).toEqual({ kind: 'EXPIRED' });
  });
});
