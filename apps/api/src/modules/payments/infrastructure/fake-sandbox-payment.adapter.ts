import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  paymentIdempotencyKey,
  providerOperationKey,
  type PaymentAttemptLookup,
  type PaymentConnectionCheck,
  type PaymentMutation,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type PaymentProviderOutcome,
  type PaymentRefundOutcome,
  type PaymentRefundRequest,
  type PaymentRefundStatusRequest,
  type PaymentStatusRequest,
  type PaymentWebhookOutcome,
  type PaymentWebhookRequest,
} from '../domain/payment-provider.js';

/**
 * - `success`, `decline`, `timeout-then-success`, `unknown`: the original instant results.
 * - `session`: hosted collection (ADR-0036): initiate returns a session and a URL; money moves
 *   only when a test calls `pay`, and the outcome is read back through `status`.
 * - `session-lost-response`: the session is created but the first response is lost (UNKNOWN);
 *   replaying the same idempotency key returns the same session.
 * - `session-create-timeout`: the create times out and nothing was created (UNKNOWN).
 */
export type SandboxScenario =
  | 'success'
  | 'decline'
  | 'timeout-then-success'
  | 'unknown'
  | 'session'
  | 'session-lost-response'
  | 'session-create-timeout';

type SessionStatus = 'OPEN' | 'PROCESSING' | 'PAID' | 'EXPIRED';

interface FakeSession {
  ref: string;
  paymentRef: string;
  attemptId: string;
  paymentId: string;
  orderId: string | undefined;
  marketId: string;
  amountMinor: bigint;
  currency: string;
  status: SessionStatus;
  url: string;
  expiresAt: Date | undefined;
  /** `feeMinor` absent: the provider has not reported a fee (yet). */
  paid?: { amountMinor: bigint; currency: string; feeMinor?: bigint; feeCurrency: string };
  /** Test hook: the metadata echoed back on the capture (default: ours). */
  metadataOverride?: { attemptId?: string };
  /** Additional payments made through the same session (a second paid tab). */
  extraPaymentRefs: string[];
}

export type FakeOperation = 'initiate' | 'status' | 'expire' | 'refund' | 'refund-status' | 'find';

/**
 * How the next refund of a given refund id behaves: `success` (default), `pending` (confirmed
 * later by `settleRefund`), `fail` (definitive refusal), `timeout` (never created, response
 * lost), `timeout-after-create` (created at the provider, the first response is lost).
 */
export type FakeRefundScenario =
  'success' | 'pending' | 'fail' | 'timeout' | 'timeout-after-create';

interface FakeRefund {
  ref: string;
  refundId: string;
  paymentRef: string;
  amountMinor: bigint;
  currency: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  fingerprint: string;
}

/** In-process test fixture only. State is deliberately ephemeral; never use for real payments. */
@Injectable()
export class FakeSandboxPaymentAdapter implements PaymentProvider {
  readonly key = 'fake-sandbox';
  readonly developmentOnly = true;
  capabilities: PaymentProviderCapabilities = {
    initiate: true,
    authorize: false,
    capture: false,
    status: true,
    void: false,
    refundFull: true,
    refundPartial: true,
    verifyWebhook: false,
    reconcile: true,
    settlementInfo: false,
    reportsFee: false,
  };

  private readonly attempts = new Map<
    string,
    { fingerprint: string; result: PaymentProviderOutcome }
  >();
  private readonly statuses = new Map<string, PaymentProviderOutcome>();
  private readonly scenarios = new Map<string, SandboxScenario>();
  private readonly sessions = new Map<string, FakeSession>();
  private readonly sessionByKey = new Map<string, { fingerprint: string; ref: string }>();
  private defaultScenario: SandboxScenario = 'success';
  private readonly refundScenarios = new Map<string, FakeRefundScenario>();
  private readonly refundsByKey = new Map<string, FakeRefund>();
  private readonly refundLostResponse = new Set<string>();

  /** Every provider call, in order (tests assert on it). */
  readonly calls: { op: FakeOperation | string; key: string }[] = [];
  /** Test hook awaited at the start of every call (e.g. to prove no DB lock is held). */
  beforeCall: ((op: string) => Promise<void>) | undefined;
  /** Test hook: makes `refund` ambiguous (a timeout, nothing created) for every refund. */
  refundAmbiguous = false;
  /** Test hook: makes `expire` ambiguous (a timeout) instead of answering. */
  expireAmbiguous = false;
  /** Test hook: `findByAttempt` cannot give a definitive answer (eventual consistency). */
  lookupInconclusive = false;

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

  /** Test-only: the scenario of every attempt without its own. */
  setDefaultScenario(scenario: SandboxScenario): void {
    this.assertNonProduction();
    this.defaultScenario = scenario;
  }

  /** Test-only: whether this provider's status reads are expected to carry a fee. */
  setReportsFee(reportsFee: boolean): void {
    this.assertNonProduction();
    this.capabilities = { ...this.capabilities, reportsFee };
  }

  /** Test-only: the provider now reports (or changes) the fee of a paid session. */
  reportFee(sessionRef: string, feeMinor: bigint, feeCurrency?: string): void {
    this.assertNonProduction();
    const paid = this.session(sessionRef).paid;
    if (!paid) throw new Error('FAKE_SESSION_NOT_PAID');
    paid.feeMinor = feeMinor;
    if (feeCurrency) paid.feeCurrency = feeCurrency;
  }

  /** Test-only: the customer paid in the hosted page (optionally a different amount or fee). */
  pay(
    sessionRef: string,
    options: {
      amountMinor?: bigint;
      currency?: string;
      feeMinor?: bigint;
      feeCurrency?: string;
      attemptIdInMetadata?: string;
    } = {},
  ): void {
    this.assertNonProduction();
    const s = this.session(sessionRef);
    if (s.status === 'PAID') {
      s.extraPaymentRefs.push(`fake-pi:${s.attemptId}:extra${s.extraPaymentRefs.length + 1}`);
      return;
    }
    s.status = 'PAID';
    s.paid = {
      amountMinor: options.amountMinor ?? s.amountMinor,
      currency: options.currency ?? s.currency,
      ...(options.feeMinor !== undefined ? { feeMinor: options.feeMinor } : {}),
      feeCurrency: options.feeCurrency ?? s.currency,
    };
    if (options.attemptIdInMetadata) {
      s.metadataOverride = { attemptId: options.attemptIdInMetadata };
    }
  }

  /** Test-only: the provider is processing the payment. */
  process(sessionRef: string): void {
    this.assertNonProduction();
    this.session(sessionRef).status = 'PROCESSING';
  }

  /** Test-only: the hosted session ended unpaid. */
  endSession(sessionRef: string): void {
    this.assertNonProduction();
    const s = this.session(sessionRef);
    if (s.status !== 'PAID') s.status = 'EXPIRED';
  }

  sessionRefOf(attemptId: string): string {
    return `fake-cs:${attemptId}`;
  }

  /** Test-only: how many payments the provider holds for a session (1 normally). */
  paymentsOf(sessionRef: string): string[] {
    const s = this.session(sessionRef);
    return s.status === 'PAID' ? [s.paymentRef, ...s.extraPaymentRefs] : [];
  }

  async initiate(input: PaymentMutation): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    await this.enter('initiate', input.idempotencyKey);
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
    const scenario = this.scenarios.get(input.attemptId) ?? this.defaultScenario;
    if (scenario === 'session-create-timeout' && !this.sessionByKey.has(input.idempotencyKey)) {
      return { kind: 'UNKNOWN', code: 'SANDBOX_TIMEOUT' };
    }
    if (scenario.startsWith('session')) {
      return this.initiateSession(input, fingerprint, scenario);
    }
    const previous = this.attempts.get(input.idempotencyKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('PAYMENT_IDEMPOTENCY_CONFLICT');
      return previous.result;
    }
    const providerPaymentId = `fake:${input.attemptId}`;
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

  private initiateSession(
    input: PaymentMutation,
    fingerprint: string,
    scenario: SandboxScenario,
  ): PaymentProviderOutcome {
    const previous = this.sessionByKey.get(input.idempotencyKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('PAYMENT_IDEMPOTENCY_CONFLICT');
      return this.openOutcome(this.session(previous.ref));
    }
    const ref = this.sessionRefOf(input.attemptId);
    const session: FakeSession = {
      ref,
      paymentRef: `fake-pi:${input.attemptId}`,
      attemptId: input.attemptId,
      paymentId: input.paymentId,
      orderId: input.orderId,
      marketId: input.marketId,
      amountMinor: input.money.amountMinor,
      currency: input.money.currency,
      status: 'OPEN',
      url: `https://fake-pay.invalid/pay/${ref}`,
      expiresAt: input.expiresAt,
      extraPaymentRefs: [],
    };
    this.sessions.set(ref, session);
    this.sessionByKey.set(input.idempotencyKey, { fingerprint, ref });
    // The create call "times out" once: the session exists, but we never saw the response.
    return scenario === 'session-lost-response'
      ? { kind: 'UNKNOWN', code: 'SANDBOX_TIMEOUT' }
      : this.openOutcome(session);
  }

  private openOutcome(s: FakeSession): PaymentProviderOutcome {
    return {
      kind: 'REQUIRES_ACTION',
      providerPaymentId: s.paymentRef,
      providerSessionRef: s.ref,
      actionUrl: s.url,
      ...(s.expiresAt ? { actionExpiresAt: s.expiresAt } : {}),
    };
  }

  async status(input: PaymentStatusRequest): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    await this.enter('status', input.providerSessionRef ?? input.providerPaymentId);
    const session = input.providerSessionRef
      ? this.sessions.get(input.providerSessionRef)
      : undefined;
    if (session) return this.sessionOutcome(session);
    return (
      this.statuses.get(input.providerPaymentId) ?? { kind: 'UNKNOWN', code: 'SANDBOX_NOT_FOUND' }
    );
  }

  private sessionOutcome(s: FakeSession): PaymentProviderOutcome {
    if (s.status === 'OPEN') return this.openOutcome(s);
    if (s.status === 'PROCESSING') return { kind: 'PROCESSING', providerPaymentId: s.paymentRef };
    if (s.status === 'EXPIRED') return { kind: 'EXPIRED' };
    const paid = s.paid!;
    return {
      kind: 'SUCCEEDED',
      // A second paid tab surfaces as a different provider payment on the same session.
      providerPaymentId: s.extraPaymentRefs.at(-1) ?? s.paymentRef,
      capture: {
        amountMinor: paid.amountMinor,
        currency: paid.currency,
        livemode: false,
        account: null,
        metadata: {
          attemptId: s.metadataOverride?.attemptId ?? s.attemptId,
          paymentId: s.paymentId,
          ...(s.orderId ? { orderId: s.orderId } : {}),
          marketId: s.marketId,
        },
        ...(paid.feeMinor !== undefined
          ? { fee: { amountMinor: paid.feeMinor, currency: paid.feeCurrency } }
          : {}),
      },
    };
  }

  async expire(
    input: PaymentMutation & { providerSessionRef: string },
  ): Promise<PaymentProviderOutcome> {
    this.assertNonProduction();
    await this.enter('expire', input.idempotencyKey);
    if (this.expireAmbiguous) throw new Error('SANDBOX_TIMEOUT');
    const s = this.sessions.get(input.providerSessionRef);
    if (!s) return { kind: 'UNKNOWN', code: 'SANDBOX_NOT_FOUND' };
    // A paid session cannot be expired: report the payment so it is applied normally (§4.4).
    if (s.status === 'OPEN') s.status = 'EXPIRED';
    return this.sessionOutcome(s);
  }

  async findByAttempt(input: {
    attemptId: string;
    createdAfter: Date;
  }): Promise<PaymentAttemptLookup> {
    this.assertNonProduction();
    await this.enter('find', input.attemptId);
    if (this.lookupInconclusive) return { kind: 'INCONCLUSIVE' };
    const found = [...this.sessions.values()].filter((s) => s.attemptId === input.attemptId);
    return found.length > 0
      ? { kind: 'FOUND', outcomes: found.map((s) => this.sessionOutcome(s)) }
      : { kind: 'NONE' };
  }

  async reconcile(input: PaymentStatusRequest): Promise<PaymentProviderOutcome> {
    return this.status(input);
  }

  /** In this process: there is nothing to reach and no key to refuse. */
  async checkConnection(): Promise<PaymentConnectionCheck> {
    this.assertNonProduction();
    return 'OK';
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
  /** Test-only: how the refund with this id behaves (set before it is first requested). */
  setRefundScenario(refundId: string, scenario: FakeRefundScenario): void {
    this.assertNonProduction();
    this.refundScenarios.set(refundId, scenario);
  }

  /** Test-only: the provider settles a pending refund. */
  settleRefund(refundRef: string, result: 'SUCCEEDED' | 'FAILED'): void {
    this.assertNonProduction();
    const r = [...this.refundsByKey.values()].find((x) => x.ref === refundRef);
    if (!r) throw new Error('FAKE_REFUND_NOT_FOUND');
    r.status = result;
  }

  /** Test-only: distinct refunds the provider holds (never more than one per idempotency key). */
  providerRefunds(): { ref: string; refundId: string; amountMinor: bigint; status: string }[] {
    return [...this.refundsByKey.values()].map((r) => ({
      ref: r.ref,
      refundId: r.refundId,
      amountMinor: r.amountMinor,
      status: r.status,
    }));
  }

  async refund(input: PaymentRefundRequest): Promise<PaymentRefundOutcome> {
    this.assertNonProduction();
    await this.enter('refund', input.idempotencyKey);
    if (input.idempotencyKey !== providerOperationKey('refund', input.refundId)) {
      throw new Error('INVALID_REFUND_IDEMPOTENCY_KEY');
    }
    if (this.refundAmbiguous) throw new Error('SANDBOX_TIMEOUT');
    const fingerprint = [
      input.providerPaymentRef,
      input.money.amountMinor.toString(),
      input.money.currency,
    ].join(':');
    const previous = this.refundsByKey.get(input.idempotencyKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('REFUND_IDEMPOTENCY_CONFLICT');
      return this.refundOutcome(previous);
    }
    const scenario = this.refundScenarios.get(input.refundId) ?? 'success';
    if (scenario === 'timeout') throw new Error('SANDBOX_TIMEOUT');
    const session = [...this.sessions.values()].find(
      (x) =>
        x.paymentRef === input.providerPaymentRef ||
        x.extraPaymentRefs.includes(input.providerPaymentRef),
    );
    const captured = session?.paid?.amountMinor ?? 0n;
    const already = [...this.refundsByKey.values()]
      .filter((r) => r.paymentRef === input.providerPaymentRef && r.status !== 'FAILED')
      .reduce((a, r) => a + r.amountMinor, 0n);
    // The provider's own limit: it never refunds more than it collected.
    if (scenario === 'fail' || already + input.money.amountMinor > captured) {
      return {
        kind: 'FAILED',
        code: scenario === 'fail' ? 'SANDBOX_REFUND_REFUSED' : 'amount_too_large',
      };
    }
    const refund: FakeRefund = {
      ref: `fake-re:${input.refundId}`,
      refundId: input.refundId,
      paymentRef: input.providerPaymentRef,
      amountMinor: input.money.amountMinor,
      currency: input.money.currency,
      status: scenario === 'pending' ? 'PENDING' : 'SUCCEEDED',
      fingerprint,
    };
    this.refundsByKey.set(input.idempotencyKey, refund);
    if (scenario === 'timeout-after-create') {
      this.refundLostResponse.add(input.idempotencyKey);
      throw new Error('SANDBOX_TIMEOUT');
    }
    return this.refundOutcome(refund);
  }

  async refundStatus(input: PaymentRefundStatusRequest): Promise<PaymentRefundOutcome> {
    this.assertNonProduction();
    await this.enter('refund-status', input.providerRefundRef ?? input.refundId);
    const found = [...this.refundsByKey.values()].find((r) =>
      input.providerRefundRef ? r.ref === input.providerRefundRef : r.refundId === input.refundId,
    );
    return found ? this.refundOutcome(found) : { kind: 'NOT_FOUND' };
  }

  private refundOutcome(r: FakeRefund): PaymentRefundOutcome {
    if (r.status === 'FAILED')
      return { kind: 'FAILED', code: 'SANDBOX_REFUND_FAILED', providerRefundRef: r.ref };
    return {
      kind: r.status,
      providerRefundRef: r.ref,
      amountMinor: r.amountMinor,
      currency: r.currency,
      livemode: false,
    };
  }
  async verifyWebhook(_input: PaymentWebhookRequest): Promise<PaymentWebhookOutcome> {
    this.assertNonProduction();
    return { kind: 'UNSUPPORTED' };
  }

  private async enter(op: FakeOperation, key: string): Promise<void> {
    this.calls.push({ op, key });
    if (this.beforeCall) await this.beforeCall(op);
  }

  private session(ref: string): FakeSession {
    const s = this.sessions.get(ref);
    if (!s) throw new Error('FAKE_SESSION_NOT_FOUND');
    return s;
  }

  private assertNonProduction(): void {
    if (this.env.NODE_ENV === 'production') throw new Error('FAKE_PAYMENT_PROVIDER_IN_PRODUCTION');
  }
}
