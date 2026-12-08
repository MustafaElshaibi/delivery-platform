import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  paymentIdempotencyKey,
  type PaymentMutation,
  type PaymentProvider,
  type PaymentProviderOutcome,
  type PaymentStatusRequest,
  type PaymentWebhookOutcome,
  type PaymentWebhookRequest,
} from '../domain/payment-provider.js';

export type SandboxScenario = 'success' | 'decline' | 'timeout-then-success' | 'unknown';

/** In-process test fixture only. State is deliberately ephemeral; never use for real payments. */
@Injectable()
export class FakeSandboxPaymentAdapter implements PaymentProvider {
  readonly key = 'fake-sandbox';
  readonly developmentOnly = true;
  readonly capabilities = {
    initiate: true,
    authorize: false,
    capture: false,
    status: true,
    void: false,
    refundFull: false,
    refundPartial: false,
    verifyWebhook: false,
    reconcile: true,
    settlementInfo: false,
  } as const;

  private readonly attempts = new Map<
    string,
    { fingerprint: string; result: PaymentProviderOutcome }
  >();
  private readonly statuses = new Map<string, PaymentProviderOutcome>();
  private readonly scenarios = new Map<string, SandboxScenario>();

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {
    this.assertNonProduction();
  }

  /** Test-only scenario configuration, keyed by our own attempt ID. */
  setScenario(attemptId: string, scenario: SandboxScenario): void {
    this.assertNonProduction();
    if (this.attempts.has(paymentIdempotencyKey(attemptId))) {
      throw new Error('PAYMENT_ATTEMPT_ALREADY_STARTED');
    }
    this.scenarios.set(attemptId, scenario);
  }

  async initiate(input: PaymentMutation): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    if (input.idempotencyKey !== paymentIdempotencyKey(input.attemptId)) {
      throw new Error('INVALID_PAYMENT_IDEMPOTENCY_KEY');
    }
    if (
      input.money.amountMinor <= 0n ||
      input.money.amountMinor > 1_000_000_000_000_000n ||
      !/^[A-Z]{3}$/.test(input.money.currency) ||
      !input.paymentId ||
      !input.marketId
    ) {
      throw new Error('INVALID_PAYMENT_REQUEST');
    }
    const fingerprint = [
      input.paymentId,
      input.marketId,
      input.money.amountMinor.toString(),
      input.money.currency,
    ].join(':');
    const previous = this.attempts.get(input.idempotencyKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('PAYMENT_IDEMPOTENCY_CONFLICT');
      return previous.result;
    }
    const providerPaymentId = `fake:${input.attemptId}`;
    const scenario = this.scenarios.get(input.attemptId) ?? 'success';
    const result: PaymentProviderOutcome =
      scenario === 'decline'
        ? { kind: 'DECLINED', code: 'SANDBOX_DECLINE' }
        : scenario === 'success'
          ? { kind: 'SUCCEEDED', providerPaymentId }
          : { kind: 'UNKNOWN', code: 'SANDBOX_TIMEOUT', providerPaymentId };
    this.attempts.set(input.idempotencyKey, { fingerprint, result });
    this.statuses.set(
      providerPaymentId,
      scenario === 'timeout-then-success' ? { kind: 'SUCCEEDED', providerPaymentId } : result,
    );
    return result;
  }

  async status(input: PaymentStatusRequest): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    return (
      this.statuses.get(input.providerPaymentId) ?? { kind: 'UNKNOWN', code: 'SANDBOX_NOT_FOUND' }
    );
  }

  async reconcile(input: PaymentStatusRequest): Promise<PaymentProviderOutcome> {
    return this.status(input);
  }

  async authorize(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    return { kind: 'UNSUPPORTED' };
  }
  async capture(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    return { kind: 'UNSUPPORTED' };
  }
  async void(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    return { kind: 'UNSUPPORTED' };
  }
  async refund(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    return { kind: 'UNSUPPORTED' };
  }
  async verifyWebhook(_input: PaymentWebhookRequest): Promise<PaymentWebhookOutcome> {
    this.assertNonProduction();
    return { kind: 'UNSUPPORTED' };
  }

  private assertNonProduction(): void {
    if (this.env.NODE_ENV === 'production') throw new Error('FAKE_PAYMENT_PROVIDER_IN_PRODUCTION');
  }
}
