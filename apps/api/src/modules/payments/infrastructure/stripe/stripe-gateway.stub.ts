import {
  StripeGatewayError,
  type StripeCreateSessionParams,
  type StripeErrorKind,
  type StripeCreateRefundParams,
  type StripeGateway,
  type StripeRefundView,
  type StripePaymentIntentView,
  type StripeSessionView,
} from './stripe-gateway.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Op =
  | 'balance'
  | 'create'
  | 'retrieve'
  | 'expire'
  | 'intent'
  | 'search'
  | 'list'
  | 'refund-create'
  | 'refund-retrieve'
  | 'refund-list';

/**
 * Deterministic in-memory stand-in for Stripe's Checkout API (test only). Behaviour is modelled on
 * the documented API: an idempotent replay returns the first response, a replay with other
 * parameters is an idempotency error, a session has no PaymentIntent until it is paid, and a
 * completed session cannot be expired.
 */
export class StripeGatewayStub implements StripeGateway {
  readonly calls: { op: Op; arg: string }[] = [];
  private readonly sessions = new Map<string, Mutable<StripeSessionView>>();
  private readonly intents = new Map<string, Mutable<StripePaymentIntentView>>();
  private readonly refunds = new Map<string, Mutable<StripeRefundView>>();
  private readonly refundByKey = new Map<string, { fingerprint: string; id: string }>();
  private readonly byKey = new Map<string, { fingerprint: string; id: string }>();
  private failures: { op: Op; kind: StripeErrorKind; afterEffect: boolean }[] = [];
  private seq = 0;
  /** Appended to every id: references are unique in a database that outlives the stub. */
  idSuffix = '';
  livemode = false;
  /** Make the search API fail (unavailable region / outage). */
  searchUnavailable = false;
  /** Pretend the session list was truncated. */
  listTruncated = false;
  /** The status a new refund starts with (`pending` models an asynchronous method). */
  refundStatusOnCreate = 'succeeded';
  /** Fee Stripe books for a payment. */
  feeAmount = 0;
  feeCurrency = 'usd';

  /** The next call of `op` throws; `afterEffect` = the work happened but the response was lost. */
  failNext(op: Op, kind: StripeErrorKind, afterEffect = false): void {
    this.failures.push({ op, kind, afterEffect });
  }

  async retrieveBalance(): Promise<{ livemode: boolean }> {
    this.enter('balance', '');
    return { livemode: this.livemode };
  }

  async createCheckoutSession(p: StripeCreateSessionParams): Promise<StripeSessionView> {
    const lost = this.enter('create', p.idempotencyKey);
    const fingerprint = JSON.stringify({ ...p, idempotencyKey: undefined });
    const previous = this.byKey.get(p.idempotencyKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new StripeGatewayError('idempotency', null, 400);
      return this.view(previous.id);
    }
    const id = `cs_test_${++this.seq}${this.idSuffix}`;
    this.sessions.set(id, {
      id,
      url: `https://checkout.stripe.test/c/pay/${id}`,
      status: 'open',
      paymentStatus: 'unpaid',
      expiresAt: p.expiresAt,
      livemode: this.livemode,
      amountTotal: p.amount,
      currency: p.currency,
      paymentIntentId: null,
      metadata: { ...p.metadata },
    });
    this.byKey.set(p.idempotencyKey, { fingerprint, id });
    if (lost) throw lost;
    return this.view(id);
  }

  async retrieveCheckoutSession(id: string): Promise<StripeSessionView> {
    this.enter('retrieve', id);
    return this.view(id);
  }

  async expireCheckoutSession(id: string, _key: string): Promise<StripeSessionView> {
    const lost = this.enter('expire', id);
    const s = this.mutable(id);
    if (s.status !== 'open') throw new StripeGatewayError('invalid_request', null, 400);
    s.status = 'expired';
    if (lost) throw lost;
    return this.view(id);
  }

  async retrievePaymentIntent(id: string): Promise<StripePaymentIntentView> {
    this.enter('intent', id);
    const p = this.intents.get(id);
    if (!p) throw new StripeGatewayError('invalid_request', 'resource_missing', 404);
    return { ...p };
  }

  async createRefund(p: StripeCreateRefundParams): Promise<StripeRefundView> {
    const lost = this.enter('refund-create', p.idempotencyKey);
    const fingerprint = JSON.stringify({ ...p, idempotencyKey: undefined });
    const previous = this.refundByKey.get(p.idempotencyKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new StripeGatewayError('idempotency', null, 400);
      return { ...this.refunds.get(previous.id)! };
    }
    const pi = this.intents.get(p.paymentIntentId);
    if (!pi) throw new StripeGatewayError('invalid_request', 'resource_missing', 404);
    // Stripe refuses more than what is left of the charge.
    const taken = [...this.refunds.values()]
      .filter(
        (r) =>
          r.paymentIntentId === p.paymentIntentId &&
          r.status !== 'failed' &&
          r.status !== 'canceled',
      )
      .reduce((a, r) => a + r.amount, 0);
    if (taken + p.amount > pi.amountReceived) {
      throw new StripeGatewayError('invalid_request', 'charge_already_refunded', 400);
    }
    const id = `re_test_${++this.seq}${this.idSuffix}`;
    this.refunds.set(id, {
      id,
      status: this.refundStatusOnCreate,
      amount: p.amount,
      currency: pi.currency,
      paymentIntentId: p.paymentIntentId,
      livemode: this.livemode,
      metadata: { ...p.metadata },
      failureReason: null,
    });
    this.refundByKey.set(p.idempotencyKey, { fingerprint, id });
    if (lost) throw lost;
    return { ...this.refunds.get(id)! };
  }

  async retrieveRefund(id: string): Promise<StripeRefundView> {
    this.enter('refund-retrieve', id);
    const r = this.refunds.get(id);
    if (!r) throw new StripeGatewayError('invalid_request', 'resource_missing', 404);
    return { ...r };
  }

  async listRefunds(paymentIntentId: string) {
    this.enter('refund-list', paymentIntentId);
    return {
      refunds: [...this.refunds.values()]
        .filter((r) => r.paymentIntentId === paymentIntentId)
        .map((r) => ({ ...r })),
      exhaustive: !this.listTruncated,
    };
  }

  /** Test control: Stripe settles a pending refund. */
  settleRefund(id: string, status: 'succeeded' | 'failed' | 'canceled'): void {
    const r = this.refunds.get(id);
    if (!r) throw new Error('STUB_NO_REFUND');
    r.status = status;
  }

  refundCount(): number {
    return this.refunds.size;
  }

  async searchPaymentIntentsByAttempt(attemptId: string): Promise<StripePaymentIntentView[]> {
    this.enter('search', attemptId);
    if (this.searchUnavailable) throw new StripeGatewayError('invalid_request', null, 400);
    return [...this.intents.values()]
      .filter((p) => p.metadata['attempt_id'] === attemptId)
      .map((p) => ({ ...p }));
  }

  async findSessionsByAttempt(attemptId: string, _createdAfter: Date) {
    this.enter('list', attemptId);
    return {
      sessions: [...this.sessions.values()]
        .filter((s) => s.metadata['attempt_id'] === attemptId)
        .map((s) => ({ ...s })),
      exhaustive: !this.listTruncated,
    };
  }

  // ── test controls ─────────────────────────────────────────────────────────────

  /** The customer paid the hosted page (optionally a different amount received). */
  pay(
    sessionId: string,
    options: { amountReceived?: number; asynchronous?: boolean } = {},
  ): string {
    const s = this.mutable(sessionId);
    const piId = `pi_test_${++this.seq}${this.idSuffix}`;
    this.intents.set(piId, {
      id: piId,
      status: options.asynchronous ? 'processing' : 'succeeded',
      amount: s.amountTotal ?? 0,
      amountReceived: options.asynchronous ? 0 : (options.amountReceived ?? s.amountTotal ?? 0),
      currency: s.currency ?? 'usd',
      livemode: this.livemode,
      metadata: { ...s.metadata },
      ...(this.feeAmount > 0 && !options.asynchronous
        ? { fee: { amount: this.feeAmount, currency: this.feeCurrency } }
        : {}),
    });
    s.status = 'complete';
    s.paymentStatus = options.asynchronous ? 'unpaid' : 'paid';
    s.paymentIntentId = piId;
    return piId;
  }

  /** Stripe let the session lapse by itself. */
  lapse(sessionId: string): void {
    this.mutable(sessionId).status = 'expired';
  }

  /** Stripe booked (or changed) the balance transaction of a payment after it succeeded. */
  bookFee(piId: string, amount: number, currency: string = this.feeCurrency): void {
    const p = this.intents.get(piId);
    if (!p) throw new Error('STUB_NO_INTENT');
    this.intents.set(piId, { ...p, fee: { amount, currency } });
  }

  /** Overrides a PaymentIntent's metadata (e.g. to model a mismatched capture). */
  setIntentMetadata(piId: string, metadata: Record<string, string>): void {
    const p = this.intents.get(piId);
    if (!p) throw new Error('STUB_NO_INTENT');
    p.metadata = metadata;
  }

  sessionCount(): number {
    return this.sessions.size;
  }

  // ── internals ────────────────────────────────────────────────────────────────

  private enter(op: Op, arg: string): StripeGatewayError | null {
    this.calls.push({ op, arg });
    const i = this.failures.findIndex((f) => f.op === op);
    if (i < 0) return null;
    const [failure] = this.failures.splice(i, 1);
    // A refusal is an answer from Stripe and carries its status; the other failures may not.
    const status = failure!.kind === 'invalid_request' ? 400 : null;
    const error = new StripeGatewayError(failure!.kind, null, status);
    if (failure!.afterEffect) return error; // thrown by the caller after the effect
    throw error;
  }

  private mutable(id: string): Mutable<StripeSessionView> {
    const s = this.sessions.get(id);
    if (!s) throw new StripeGatewayError('invalid_request', 'resource_missing', 404);
    return s;
  }

  private view(id: string): StripeSessionView {
    return { ...this.mutable(id) };
  }
}
