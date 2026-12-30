import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AppEnv } from '../../../config/env.js';
import {
  type PayoutInitiateRequest,
  type PayoutProvider,
  type PayoutProviderOutcome,
  type PayoutStatusRequest,
  type PayoutWebhookEvent,
  type PayoutWebhookRequest,
  type PayoutWebhookResult,
  sanitizeProviderText,
} from '../domain/payout-provider.js';

export const FAKE_PAYOUT_PROVIDER_KEY = 'fake-sandbox';
export const FAKE_PAYOUT_SIGNATURE_HEADER = 'x-fake-payout-signature';
/** Used when PAYOUT_WEBHOOK_SECRET is unset. The fake never runs in production, so this is no secret. */
const DEFAULT_SECRET = 'fake-payout-webhook-secret';

/**
 * What the next `initiate` does instead of the default (accept, then finish when told to):
 * - `DECLINE`: refused before acceptance (the provider holds nothing).
 * - `TIMEOUT_BEFORE_ACCEPTANCE`: answers UNKNOWN and holds nothing.
 * - `TIMEOUT_AFTER_ACCEPTANCE`: accepts, then answers UNKNOWN (the response was lost).
 * - `SUCCEED_IMMEDIATELY`: accepts and has already paid.
 * - `AMOUNT_MISMATCH`: accepts and later pays a different amount than asked.
 */
export type FakePayoutFault =
  | 'DECLINE'
  | 'TIMEOUT_BEFORE_ACCEPTANCE'
  | 'TIMEOUT_AFTER_ACCEPTANCE'
  | 'SUCCEED_IMMEDIATELY'
  | 'AMOUNT_MISMATCH';

type FakeStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'RETURNED';

interface FakePayout {
  readonly ref: string;
  readonly key: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  /** What the provider pays out (differs from the amount only under AMOUNT_MISMATCH). */
  paidMinor: bigint;
  feeMinor: bigint;
  status: FakeStatus;
  failureCode?: string;
  /** Hidden from `status` (the provider "has no record"), as after a lost request. */
  hidden: boolean;
}

export interface FakeCall {
  readonly op: 'initiate' | 'status';
  readonly key: string;
}

/**
 * An in-process, deterministic payout provider for development and tests (D-041). Nothing leaves
 * the process and no money moves. It is selected only by `PAYOUT_PROVIDER=fake-sandbox` and refuses
 * to be built in production. Faults are injected by tests; `initiate` is idempotent on its key, as a
 * real provider's must be.
 */
export class FakeSandboxPayoutAdapter implements PayoutProvider {
  readonly key = FAKE_PAYOUT_PROVIDER_KEY;
  readonly capabilities = {
    initiate: true,
    status: true,
    verifyWebhook: true,
    reportsFee: true,
    reportsReturn: true,
  } as const;
  readonly signatureHeader = FAKE_PAYOUT_SIGNATURE_HEADER;

  readonly calls: FakeCall[] = [];
  private readonly payouts = new Map<string, FakePayout>();
  private readonly faults: FakePayoutFault[] = [];
  /** Keys the provider declined: a repeat of the same key gets the same answer. */
  private readonly declined = new Map<string, string>();
  private statusErrors = 0;
  readonly environmentWebhookSecret: string;

  constructor(env: Pick<AppEnv, 'NODE_ENV' | 'PAYOUT_WEBHOOK_SECRET'>) {
    if (env.NODE_ENV === 'production') throw new Error('FAKE_PAYOUT_PROVIDER_IN_PRODUCTION');
    // The built-in secret is public: only development and tests may use it.
    if (!env.PAYOUT_WEBHOOK_SECRET && env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') {
      throw new Error('FAKE_PAYOUT_PROVIDER_NEEDS_SECRET');
    }
    this.environmentWebhookSecret = env.PAYOUT_WEBHOOK_SECRET ?? DEFAULT_SECRET;
  }

  // ── fault injection and scripting (tests) ─────────────────────────────────────────────────────

  /** The next `initiate` call misbehaves this way (queued: one fault per call). */
  inject(fault: FakePayoutFault): void {
    this.faults.push(fault);
  }

  /** The next `status` read throws, as a provider outage would. */
  failNextStatus(times = 1): void {
    this.statusErrors += times;
  }

  /** The provider pays out what it accepted, with an optional fee. */
  settle(key: string, options: { feeMinor?: bigint } = {}): void {
    const p = this.require(key);
    p.status = 'SUCCEEDED';
    p.feeMinor = options.feeMinor ?? 0n;
  }

  fail(key: string, code = 'INSUFFICIENT_FUNDS'): void {
    const p = this.require(key);
    p.status = 'FAILED';
    p.failureCode = code;
  }

  /** The bank returned a payout that had succeeded. */
  bankReturn(key: string): void {
    this.require(key).status = 'RETURNED';
  }

  /** The provider answers NOT_FOUND for this key from now on (it keeps what it accepted). */
  hide(key: string, hidden = true): void {
    this.require(key).hidden = hidden;
  }

  has(key: string): boolean {
    return this.payouts.has(key);
  }

  statusOf(key: string): FakeStatus | undefined {
    return this.payouts.get(key)?.status;
  }

  initiateCount(key: string): number {
    return this.calls.filter((c) => c.op === 'initiate' && c.key === key).length;
  }

  /** A signed webhook body and header for what this fake holds, as the provider would send it. */
  signedEvent(
    key: string,
    options: { eventId?: string; type?: string; nowSeconds?: number } = {},
  ): { body: string; signature: string; eventId: string } {
    const p = this.require(key);
    const eventId = options.eventId ?? `evt_fake_${randomUUID()}`;
    const type =
      options.type ??
      {
        PENDING: 'payout.processing',
        SUCCEEDED: 'payout.paid',
        FAILED: 'payout.failed',
        RETURNED: 'payout.returned',
      }[p.status];
    const body = JSON.stringify({
      id: eventId,
      type,
      livemode: false,
      created: options.nowSeconds ?? Math.floor(Date.now() / 1000),
      data: {
        idempotency_key: p.key,
        payout_ref: p.ref,
        amount_minor: p.paidMinor.toString(),
        currency: p.currency,
        fee_minor: p.feeMinor.toString(),
        failure_code: p.failureCode,
      },
    });
    const t = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    return { body, signature: this.sign(t, body), eventId };
  }

  /** Signs an arbitrary body (for tests that need a verified but unusual event). */
  sign(timestampSeconds: number, body: string, secret = this.environmentWebhookSecret): string {
    const mac = createHmac('sha256', secret)
      .update(`${timestampSeconds}.`)
      .update(body)
      .digest('hex');
    return `t=${timestampSeconds},v1=${mac}`;
  }

  // ── the port ──────────────────────────────────────────────────────────────────────────────────

  initiate(input: PayoutInitiateRequest): Promise<PayoutProviderOutcome> {
    this.calls.push({ op: 'initiate', key: input.idempotencyKey });
    const existing = this.payouts.get(input.idempotencyKey);
    if (existing) return Promise.resolve(this.outcomeOf(existing));
    const fault = this.faults.shift();
    const earlier = this.declined.get(input.idempotencyKey);
    if (earlier) return Promise.resolve({ kind: 'DECLINED', code: earlier });
    if (fault === 'DECLINE') {
      this.declined.set(input.idempotencyKey, 'DESTINATION_REFUSED');
      return Promise.resolve({ kind: 'DECLINED', code: 'DESTINATION_REFUSED' });
    }
    if (fault === 'TIMEOUT_BEFORE_ACCEPTANCE') {
      return Promise.resolve({ kind: 'UNKNOWN', code: 'TIMEOUT' });
    }
    const p: FakePayout = {
      ref: this.refOf(input.idempotencyKey),
      key: input.idempotencyKey,
      amountMinor: input.money.amountMinor,
      currency: input.money.currency,
      paidMinor:
        fault === 'AMOUNT_MISMATCH' ? input.money.amountMinor - 1n : input.money.amountMinor,
      feeMinor: 0n,
      status: 'PENDING',
      hidden: false,
    };
    this.payouts.set(input.idempotencyKey, p);
    if (fault === 'SUCCEED_IMMEDIATELY') p.status = 'SUCCEEDED';
    if (fault === 'AMOUNT_MISMATCH') p.status = 'SUCCEEDED';
    if (fault === 'TIMEOUT_AFTER_ACCEPTANCE') {
      return Promise.resolve({ kind: 'UNKNOWN', code: 'TIMEOUT' });
    }
    return Promise.resolve(this.outcomeOf(p));
  }

  status(input: PayoutStatusRequest): Promise<PayoutProviderOutcome> {
    this.calls.push({ op: 'status', key: input.idempotencyKey });
    if (this.statusErrors > 0) {
      this.statusErrors -= 1;
      return Promise.reject(new Error('FAKE_PAYOUT_PROVIDER_UNAVAILABLE'));
    }
    const p = this.payouts.get(input.idempotencyKey);
    if (!p || p.hidden) return Promise.resolve({ kind: 'NOT_FOUND' });
    return Promise.resolve(this.outcomeOf(p));
  }

  verifyWebhook(input: PayoutWebhookRequest): PayoutWebhookResult {
    const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(input.signatureHeader);
    if (!match) return { kind: 'INVALID' };
    const t = Number(match[1]);
    const given = Buffer.from(match[2]!, 'hex');
    const signedWith = (secret: string) => {
      const expected = createHmac('sha256', secret)
        .update(`${t}.`)
        .update(Buffer.from(input.rawBody))
        .digest();
      return given.length === expected.length && timingSafeEqual(given, expected);
    };
    if (!input.secrets.some(signedWith)) return { kind: 'INVALID' };
    const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.abs(now - t) > input.toleranceSeconds) return { kind: 'OUTSIDE_TOLERANCE' };
    const event = parseFakeEvent(Buffer.from(input.rawBody));
    return event ? { kind: 'VERIFIED', event } : { kind: 'INVALID' };
  }

  // ── internals ─────────────────────────────────────────────────────────────────────────────────

  private outcomeOf(p: FakePayout): PayoutProviderOutcome {
    switch (p.status) {
      case 'PENDING':
        return { kind: 'ACCEPTED', providerRef: p.ref };
      case 'SUCCEEDED':
        return {
          kind: 'SUCCEEDED',
          providerRef: p.ref,
          amountMinor: p.paidMinor,
          currency: p.currency,
          ...(p.feeMinor > 0n ? { feeMinor: p.feeMinor } : {}),
        };
      case 'FAILED':
        return { kind: 'FAILED', code: p.failureCode ?? 'FAILED', providerRef: p.ref };
      case 'RETURNED':
        return { kind: 'RETURNED', providerRef: p.ref };
    }
  }

  private refOf(key: string): string {
    return `fkpo_${createHash('sha256').update(key).digest('hex').slice(0, 20)}`;
  }

  private require(key: string): FakePayout {
    const p = this.payouts.get(key);
    if (!p) throw new Error('FAKE_PAYOUT_NOT_FOUND');
    return p;
  }
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const MINOR = /^[0-9]{1,18}$/;

/** The fake's event body → the allow-listed event. Everything else in the body is dropped. */
export function parseFakeEvent(rawBody: Buffer): PayoutWebhookEvent | null {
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
  const payoutKey = text(data.idempotency_key);
  const rawRef = text(data.payout_ref);
  const providerRef = rawRef ? sanitizeProviderText(rawRef) : undefined;
  const amount = text(data.amount_minor);
  const fee = text(data.fee_minor);
  const currency = text(data.currency);
  const code = sanitizeProviderText(text(data.failure_code) ?? 'FAILED');

  let outcome: PayoutProviderOutcome | undefined;
  if (type === 'payout.paid') {
    outcome =
      providerRef && amount && MINOR.test(amount) && currency && /^[A-Z]{3}$/.test(currency)
        ? {
            kind: 'SUCCEEDED',
            providerRef,
            amountMinor: BigInt(amount),
            currency,
            ...(fee && MINOR.test(fee) && BigInt(fee) > 0n ? { feeMinor: BigInt(fee) } : {}),
          }
        : { kind: 'UNKNOWN', code: 'UNREADABLE' };
  } else if (type === 'payout.processing') {
    outcome = providerRef ? { kind: 'ACCEPTED', providerRef } : undefined;
  } else if (type === 'payout.failed') {
    outcome = { kind: 'FAILED', code, ...(providerRef ? { providerRef } : {}) };
  } else if (type === 'payout.returned') {
    outcome = { kind: 'RETURNED', ...(providerRef ? { providerRef } : {}) };
  }
  return {
    eventId: id.slice(0, 255),
    eventType: type.slice(0, 64),
    livemode: e.livemode,
    createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
    ...(payoutKey ? { payoutKey: payoutKey.slice(0, 80) } : {}),
    ...(providerRef ? { providerRef } : {}),
    ...(outcome ? { outcome } : {}),
  };
}
