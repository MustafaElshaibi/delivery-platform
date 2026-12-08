import { parseEnv } from '../../../config/env.js';
import { paymentIdempotencyKey, type PaymentMutation } from '../domain/payment-provider.js';
import { FakeSandboxPaymentAdapter } from './fake-sandbox-payment.adapter.js';

const rawEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://:p@localhost:6379/0',
  OTP_HMAC_SECRET: 'x'.repeat(32),
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  PAYMENT_PROVIDER: 'fake-sandbox',
};
const env = parseEnv(rawEnv);

function request(attemptId: string): PaymentMutation {
  return {
    attemptId,
    idempotencyKey: paymentIdempotencyKey(attemptId),
    paymentId: 'payment-1',
    marketId: 'market-1',
    money: { amountMinor: 12345n, currency: 'YER' },
  };
}

describe('fake sandbox payment provider', () => {
  it('declares capabilities and returns typed unsupported outcomes', async () => {
    const fake = new FakeSandboxPaymentAdapter(env);
    expect(fake.developmentOnly).toBe(true);
    expect(fake.capabilities).toMatchObject({
      initiate: true,
      status: true,
      reconcile: true,
      refundFull: false,
      verifyWebhook: false,
    });
    expect(await fake.capture(request('a'))).toEqual({ kind: 'UNSUPPORTED' });
    expect(await fake.verifyWebhook({ payload: new Uint8Array(), signature: '' })).toEqual({
      kind: 'UNSUPPORTED',
    });
  });

  it.each(['success', 'decline', 'timeout-then-success', 'unknown'] as const)(
    '%s is deterministic across retry and status lookup',
    async (scenario) => {
      const fake = new FakeSandboxPaymentAdapter(env);
      fake.setScenario('attempt-1', scenario);
      const input = request('attempt-1');
      const first = await fake.initiate(input);
      expect(await fake.initiate(input)).toEqual(first);
      const status = await fake.status({ providerPaymentId: 'fake:attempt-1' });
      if (scenario === 'success') expect(first.kind).toBe('SUCCEEDED');
      if (scenario === 'decline') expect(first.kind).toBe('DECLINED');
      if (scenario === 'unknown') expect(status.kind).toBe('UNKNOWN');
      if (scenario === 'timeout-then-success') {
        expect(first.kind).toBe('UNKNOWN');
        expect(status.kind).toBe('SUCCEEDED');
        expect(await fake.reconcile({ providerPaymentId: 'fake:attempt-1' })).toEqual(status);
      }
    },
  );

  it('rejects key misuse, changed retry parameters and invalid money', async () => {
    const fake = new FakeSandboxPaymentAdapter(env);
    await expect(fake.initiate({ ...request('a'), idempotencyKey: 'other' })).rejects.toThrow(
      'INVALID_PAYMENT_IDEMPOTENCY_KEY',
    );
    await expect(
      fake.initiate({ ...request('a'), money: { amountMinor: 0n, currency: 'YER' } }),
    ).rejects.toThrow('INVALID_PAYMENT_REQUEST');
    await fake.initiate(request('a'));
    await expect(
      fake.initiate({ ...request('a'), money: { amountMinor: 12n, currency: 'YER' } }),
    ).rejects.toThrow('PAYMENT_IDEMPOTENCY_CONFLICT');
  });

  it('coalesces concurrent retries of one attempt', async () => {
    const fake = new FakeSandboxPaymentAdapter(env);
    fake.setScenario('a', 'timeout-then-success');
    const [first, second] = await Promise.all([
      fake.initiate(request('a')),
      fake.initiate(request('a')),
    ]);
    expect(first).toEqual(second);
    expect(first.kind).toBe('UNKNOWN');
    expect(() => paymentIdempotencyKey('')).toThrow('PAYMENT_ATTEMPT_ID_REQUIRED');
  });

  it('refuses production at configuration and adapter boundaries', () => {
    expect(() =>
      parseEnv({ ...rawEnv, NODE_ENV: 'production', PAYMENT_PROVIDER: 'fake-sandbox' }),
    ).toThrow(/PAYMENT_PROVIDER/);
    expect(() => new FakeSandboxPaymentAdapter({ ...env, NODE_ENV: 'production' })).toThrow(
      'FAKE_PAYMENT_PROVIDER_IN_PRODUCTION',
    );
  });
});
