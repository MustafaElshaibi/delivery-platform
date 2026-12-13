import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  type AttemptStatus,
  decideCapture,
  decideObservation,
  isLiveAttempt,
  isTerminalAttempt,
  type ObligationStatus,
  type ObservationKind,
  obligationAfterAttempt,
  OPEN_OBLIGATION_STATUSES,
} from '../domain/online-payment.js';
import {
  type PaymentAttemptLookup,
  type PaymentEvidenceMetadata,
  type PaymentMutation,
  type PaymentProviderOutcome,
  providerOperationKey,
} from '../domain/payment-provider.js';
import { OnlinePostingsService } from './online-postings.service.js';
import { RefundsService } from './refunds.service.js';
import { type LockedOrder, OrderPaymentRegistry } from './order-payment.port.js';
import { PaymentRegistryService } from './payment-registry.service.js';
import {
  openCase,
  recordTransition,
  resolveCases,
  type TransitionSource,
} from './payment-records.js';

const SYNC_MIN_INTERVAL_SECONDS = 10;
/** Slack for the provider search: its clock and ours need not agree. */
const LOOKUP_CLOCK_SLACK_MS = 300_000;

/** What a metadata search for an attempt with no stored reference answered (§12a 1). */
export type AttemptLookupResult = 'FOUND' | 'NONE' | 'INCONCLUSIVE' | 'ERROR';

export interface ProviderObservation {
  kind: ObservationKind;
  source: TransitionSource;
  providerEventId?: string | null;
  amountMinor?: bigint;
  currency?: string;
  providerSessionRef?: string;
  providerPaymentRef?: string;
  metadata?: PaymentEvidenceMetadata;
  livemode?: boolean;
  account?: string | null;
  fee?: { amountMinor: bigint; currency: string };
  failureCode?: string;
  actionUrl?: string;
  actionExpiresAt?: Date;
}

export interface ApplyResult {
  outcome: 'APPLIED' | 'DUPLICATE' | 'STALE' | 'ANOMALY';
  attemptStatus: AttemptStatus;
  captureRole?: 'PRIMARY' | 'UNAPPLIED';
}

export interface CheckoutSession {
  redirectUrl: string;
  expiresAt: Date | null;
  attemptId: string;
}

export interface OnlinePaymentView {
  paymentId: string;
  status: string;
  currency: string;
  amountMinor: string;
  capturedMinor: string;
  paymentDeadline: Date | null;
  attemptsRemaining: number;
  attempt: {
    id: string;
    sequence: number;
    status: string;
    sessionExpiresAt: Date | null;
    failureCode: string | null;
  } | null;
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);

interface TransitionContext {
  source: TransitionSource;
  requestId?: string | null;
  providerEventId?: string | null;
  /** The admin who approved a resolution. */
  actorId?: string | null;
}

type Attempt = NonNullable<Awaited<ReturnType<TransactionClient['paymentAttempt']['findUnique']>>>;
type Payment = NonNullable<Awaited<ReturnType<TransactionClient['payment']['findUnique']>>>;

/**
 * The online payment aggregate (ADR-0036, T-PAYMENT-001): the obligation, its attempts and every
 * provider observation. Lock order everywhere: order (through the ordering port) → payment →
 * attempt. A provider is NEVER called inside a database transaction: attempts are committed
 * first, the provider call runs between transactions, and its outcome is applied in a second one.
 */
/** The money side of a closed online order. */
export type ClosingConsequence = 'VOIDED' | 'REFUND_REQUESTED' | 'PENDING_RECONCILIATION';

@Injectable()
export class OnlinePaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderPaymentRegistry,
    private readonly registry: PaymentRegistryService,
    private readonly postings: OnlinePostingsService,
    private readonly refunds: RefundsService,
    private readonly outbox: OutboxWriter,
    private readonly markets: MarketQueries,
    private readonly policies: PolicyResolver,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ── O1: the obligation of an online order ──────────────────────────────────

  async createOnlineObligation(
    tx: TransactionClient,
    input: {
      orderId: string;
      marketId: string;
      currency: string;
      expectedMinor: bigint;
      paymentDeadline: Date;
      expiryGraceSeconds: number;
      maxAttempts: number;
      actorId: string;
      requestId?: string | null;
    },
  ): Promise<void> {
    const payment = await tx.payment.create({
      data: {
        orderId: input.orderId,
        marketId: input.marketId,
        method: 'ONLINE',
        status: 'PENDING',
        currency: input.currency,
        expectedMinor: input.expectedMinor,
        collectionMode: 'CAPTURE_AT_CHECKOUT',
        paymentDeadline: input.paymentDeadline,
        expiryGraceSeconds: input.expiryGraceSeconds,
        maxAttempts: input.maxAttempts,
      },
    });
    await recordTransition(tx, {
      subjectType: 'PAYMENT',
      subjectId: payment.id,
      paymentId: payment.id,
      from: null,
      to: 'PENDING',
      actor: { type: 'USER', id: input.actorId },
      source: 'API',
      reasonCode: 'ORDER_PLACED',
      requestId: input.requestId ?? null,
    });
    await this.outbox.append(tx, {
      eventType: 'payment.obligation_created',
      aggregateType: 'payment',
      aggregateId: payment.id,
      payload: {
        orderId: input.orderId,
        paymentId: payment.id,
        paymentDeadline: input.paymentDeadline.toISOString(),
        expiryGraceSeconds: input.expiryGraceSeconds,
      },
    });
  }

  // ── 4.1 Start or resume payment ────────────────────────────────────────────

  async startCheckout(
    orderId: string,
    customerId: string,
    ctx: { requestId?: string | null } = {},
  ): Promise<CheckoutSession> {
    // At most: one stored-session expiry or one metadata search, then the new attempt.
    for (let round = 0; round < 3; round += 1) {
      // Tx A: decide what to do and commit the attempt BEFORE any provider call.
      const step = await this.prisma.$transaction((tx) =>
        this.prepareAttempt(tx, orderId, customerId, ctx.requestId ?? null),
      );
      if (step.kind === 'READY') return step.session;
      if (step.kind === 'EXPIRE_FIRST') {
        // The session ran out its provider expiry: end it at the provider (no tx open) so a new
        // attempt can only start after the provider confirms the old one is over.
        await this.expireAttempt(step.attemptId);
        continue;
      }
      if (step.kind === 'LOOKUP') {
        // §12a 1: the replay window has passed. Search by our metadata, never create.
        const found = await this.lookupAttempt(step.attemptId, 'API');
        if (found === 'NONE') {
          await this.prisma.$transaction((tx) =>
            this.endAttemptNotAtProvider(tx, step.attemptId, {
              source: 'API',
              reasonCode: 'PROVIDER_HOLDS_NOTHING',
              requestId: ctx.requestId ?? null,
            }),
          );
        } else if (found !== 'FOUND') {
          throw conflict(
            'PAYMENT_NEEDS_REVIEW',
            'We are confirming the status of your payment. Please check again shortly.',
          );
        }
        continue;
      }
      // Outside any transaction: the provider call.
      const adapter = this.registry.adapterFor(step.attempt.providerKey);
      if (!adapter) throw conflict('PAYMENT_METHOD_UNAVAILABLE', 'Online payment is unavailable.');
      let outcome: PaymentProviderOutcome;
      try {
        outcome = await adapter.initiate({
          attemptId: step.attempt.id,
          idempotencyKey: step.attempt.idempotencyKey,
          paymentId: step.attempt.paymentId,
          marketId: step.attempt.marketId,
          orderId,
          money: { amountMinor: step.attempt.amountMinor, currency: step.attempt.currency },
          returnUrls: this.returnUrls(orderId),
          expiresAt: step.paymentDeadline,
        });
      } catch {
        outcome = { kind: 'UNKNOWN', code: 'PROVIDER_ERROR' };
      }
      // Tx B: apply the outcome.
      const done = await this.prisma.$transaction((tx) =>
        this.finishAttempt(
          tx,
          step.attempt.id,
          outcome,
          step.paymentDeadline,
          ctx.requestId ?? null,
        ),
      );
      if (done.kind === 'SESSION') return done.session;
      if (done.kind === 'REFUSED') {
        throw conflict(
          'PAYMENT_START_REFUSED',
          'The payment provider could not start the payment.',
        );
      }
      throw conflict(
        'PAYMENT_START_UNCERTAIN',
        'We could not confirm the payment page yet. Try again in a moment; you will not be charged twice.',
      );
    }
    throw conflict('PAYMENT_IN_PROGRESS', 'A payment is already in progress for this order.');
  }

  private returnUrls(orderId: string): { success: string; cancel: string } {
    const base = (this.env.PAYMENT_RETURN_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
    return {
      success: `${base}/orders/${orderId}/payment?result=success`,
      cancel: `${base}/orders/${orderId}/payment?result=cancelled`,
    };
  }

  private async prepareAttempt(
    tx: TransactionClient,
    orderId: string,
    customerId: string,
    requestId: string | null,
  ): Promise<
    | { kind: 'READY'; session: CheckoutSession }
    | { kind: 'EXPIRE_FIRST'; attemptId: string }
    | { kind: 'LOOKUP'; attemptId: string }
    | { kind: 'INITIATE'; attempt: Attempt; paymentDeadline: Date }
  > {
    const port = this.orders.get();
    const order = await port.lockOrder(tx, orderId);
    if (order.customerId !== customerId) throw notFound();
    const payment = await tx.payment.findFirst({ where: { orderId, method: 'ONLINE' } });
    if (!payment || order.status !== 'AWAITING_PAYMENT' || !payment.paymentDeadline) {
      throw conflict('PAYMENT_NOT_OPEN', 'This order is not waiting for payment.');
    }
    if (order.now.getTime() >= payment.paymentDeadline.getTime()) {
      throw conflict('PAYMENT_WINDOW_CLOSED', 'The time to pay for this order has passed.');
    }
    await this.lockPayment(tx, payment.id);
    const current = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    if (!OPEN_OBLIGATION_STATUSES.includes(current.status as ObligationStatus)) {
      throw conflict('PAYMENT_NOT_OPEN', 'This order is not waiting for payment.');
    }
    const attempts = await tx.paymentAttempt.findMany({
      where: { paymentId: payment.id },
      orderBy: { sequence: 'desc' },
    });
    const live = attempts.find((a) => isLiveAttempt(a.status));
    if (live) {
      if (live.status === 'REQUIRES_ACTION') {
        const stillOpen = live.actionExpiresAt === null || live.actionExpiresAt > order.now;
        if (live.actionUrl && stillOpen) {
          return {
            kind: 'READY',
            session: {
              redirectUrl: live.actionUrl,
              expiresAt: live.actionExpiresAt ?? payment.paymentDeadline,
              attemptId: live.id,
            },
          };
        }
        return { kind: 'EXPIRE_FIRST', attemptId: live.id };
      }
      if ((live.status === 'CREATED' || live.status === 'UNKNOWN') && !live.providerSessionRef) {
        const ageSeconds = (order.now.getTime() - live.createdAt.getTime()) / 1000;
        const settings = await this.policies.require(
          'payments.reconciliation',
          { marketId: order.marketId },
          tx,
        );
        if (ageSeconds < settings.idempotencyReplayWindowSeconds) {
          // §12a 1: reuse the SAME key inside the replay window; the provider returns the same
          // session, never a second one.
          return { kind: 'INITIATE', attempt: live, paymentDeadline: payment.paymentDeadline };
        }
        await openCase(tx, {
          kind: 'ATTEMPT_CREATE_UNKNOWN',
          attemptId: live.id,
          paymentId: payment.id,
          providerConfigId: live.providerConfigId,
          status: 'OPEN',
          evidence: { type: 'REPLAY_WINDOW_PASSED', reason: 'NO_SESSION_STORED' },
        });
        return { kind: 'LOOKUP', attemptId: live.id };
      }
      throw conflict('PAYMENT_IN_PROGRESS', 'A payment is already in progress for this order.');
    }
    const maxAttempts = payment.maxAttempts ?? 1;
    if (attempts.length >= maxAttempts) {
      throw conflict('PAYMENT_ATTEMPTS_EXHAUSTED', 'The payment attempt limit has been reached.');
    }
    const market = await this.markets.get(order.marketId, tx);
    const route = market
      ? await this.registry.resolveRoute({
          method: 'CARD',
          country: market.countryCode ?? '',
          marketId: order.marketId,
          currency: order.currency,
          mode: 'SANDBOX',
          capability: 'initiate',
        })
      : null;
    if (!route) {
      throw conflict('PAYMENT_METHOD_UNAVAILABLE', 'Online payment is not available right now.');
    }
    const idRows = await tx.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
    const id = idRows[0]?.id;
    if (!id) throw new Error('uuidv7() returned no row');
    const attempt = await tx.paymentAttempt.create({
      data: {
        id,
        paymentId: payment.id,
        orderId,
        marketId: payment.marketId,
        sequence: (attempts[0]?.sequence ?? 0) + 1,
        currency: payment.currency,
        amountMinor: payment.expectedMinor,
        providerConfigId: route.configId,
        providerKey: route.adapter.key,
        providerMode: route.mode,
        idempotencyKey: `payment-attempt:${id}`,
        status: 'CREATED',
      },
    });
    await recordTransition(tx, {
      subjectType: 'ATTEMPT',
      subjectId: attempt.id,
      paymentId: payment.id,
      from: null,
      to: 'CREATED',
      actor: { type: 'USER', id: customerId },
      source: 'API',
      reasonCode: 'CHECKOUT_REQUESTED',
      requestId,
    });
    return { kind: 'INITIATE', attempt, paymentDeadline: payment.paymentDeadline };
  }

  private async finishAttempt(
    tx: TransactionClient,
    attemptId: string,
    outcome: PaymentProviderOutcome,
    paymentDeadline: Date,
    requestId: string | null,
  ): Promise<
    { kind: 'SESSION'; session: CheckoutSession } | { kind: 'REFUSED' } | { kind: 'UNCERTAIN' }
  > {
    const first = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    await this.orders.get().lockOrder(tx, first.orderId);
    await this.lockPayment(tx, first.paymentId);
    await this.lockAttempt(tx, attemptId);
    const attempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: attempt.paymentId } });
    if (attempt.status !== 'CREATED' && attempt.status !== 'UNKNOWN') {
      // Moved on already (e.g. a webhook arrived first).
      if (attempt.status === 'REQUIRES_ACTION' && attempt.actionUrl) {
        return {
          kind: 'SESSION',
          session: {
            redirectUrl: attempt.actionUrl,
            expiresAt: attempt.actionExpiresAt ?? paymentDeadline,
            attemptId,
          },
        };
      }
      return { kind: 'UNCERTAIN' };
    }
    const base = { source: 'API' as const, requestId };
    if (outcome.kind === 'REQUIRES_ACTION') {
      const sessionRef = outcome.providerSessionRef ?? outcome.providerPaymentId;
      const updated = await this.moveAttempt(
        tx,
        attempt,
        'REQUIRES_ACTION',
        {
          providerSessionRef: attempt.providerSessionRef ?? sessionRef,
          providerPaymentRef:
            attempt.providerPaymentRef ??
            (outcome.providerSessionRef ? outcome.providerPaymentId : null),
          actionUrl: outcome.actionUrl,
          actionExpiresAt: outcome.actionExpiresAt ?? paymentDeadline,
        },
        'SESSION_CREATED',
        base,
      );
      await this.mirrorObligation(tx, payment, 'REQUIRES_ACTION', base);
      // An ambiguous create that the provider now answers: the case is over.
      await tx.$executeRaw`
        UPDATE payment_reconciliation_cases
           SET status = 'RESOLVED', resolution = 'PROVIDER_CONFIRMED', resolved_at = now(),
               updated_at = now(), version = version + 1
         WHERE kind = 'ATTEMPT_CREATE_UNKNOWN' AND subject_type = 'ATTEMPT'
           AND subject_id = ${attemptId}::uuid AND status <> 'RESOLVED'`;
      return {
        kind: 'SESSION',
        session: {
          redirectUrl: outcome.actionUrl,
          expiresAt: updated.actionExpiresAt,
          attemptId,
        },
      };
    }
    if (outcome.kind === 'SUCCEEDED' || outcome.kind === 'PROCESSING') {
      // A synchronous result is only evidence once it carries the captured amount; otherwise it
      // is processing and the status read (sync) decides. Applied through the one function.
      const obs: ProviderObservation =
        outcome.kind === 'SUCCEEDED' && outcome.capture
          ? {
              kind: 'CAPTURED',
              source: 'API',
              amountMinor: outcome.capture.amountMinor,
              currency: outcome.capture.currency,
              providerPaymentRef: outcome.providerPaymentId,
              metadata: outcome.capture.metadata,
              livemode: outcome.capture.livemode,
              account: outcome.capture.account,
              ...(outcome.capture.fee ? { fee: outcome.capture.fee } : {}),
            }
          : { kind: 'PENDING', source: 'API', providerPaymentRef: outcome.providerPaymentId };
      await this.applyLocked(tx, attempt, payment, obs);
      return { kind: 'UNCERTAIN' };
    }
    if (
      outcome.kind === 'DECLINED' ||
      outcome.kind === 'UNSUPPORTED' ||
      outcome.kind === 'EXPIRED'
    ) {
      // Definitive refusal of the create: no money is possible (A4; A9 when replayed).
      await this.moveAttempt(
        tx,
        attempt,
        'FAILED',
        {
          lastFailureCode: outcome.kind === 'DECLINED' ? outcome.code.slice(0, 64) : outcome.kind,
        },
        'PROVIDER_REFUSED',
        base,
      );
      await this.mirrorObligation(tx, payment, 'FAILED', base);
      return { kind: 'REFUSED' };
    }
    // UNKNOWN (A3): the provider may have created the session. Keep the same key.
    if (attempt.status === 'CREATED') {
      await this.moveAttempt(tx, attempt, 'UNKNOWN', {}, 'CREATE_OUTCOME_UNKNOWN', base);
      await this.mirrorObligation(tx, payment, 'UNKNOWN', base);
    }
    await openCase(tx, {
      kind: 'ATTEMPT_CREATE_UNKNOWN',
      attemptId,
      paymentId: payment.id,
      providerConfigId: attempt.providerConfigId,
      status: 'OPEN',
      evidence: { type: 'CREATE_OUTCOME_UNKNOWN' },
    });
    return { kind: 'UNCERTAIN' };
  }

  // ── Recovery of an attempt whose create outcome is unknown (§7.2, §12a 1) ──

  /** Applies the outcome of a replayed session create (same key, inside the window only). */
  async applyCreateOutcome(attemptId: string, outcome: PaymentProviderOutcome): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const attempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: attempt.paymentId } });
      await this.finishAttempt(tx, attemptId, outcome, payment.paymentDeadline ?? new Date(), null);
    });
  }

  /** The create request of an attempt, exactly as first sent (same key, same amount). */
  createRequest(attempt: Attempt, paymentDeadline: Date): PaymentMutation {
    return {
      attemptId: attempt.id,
      idempotencyKey: attempt.idempotencyKey,
      paymentId: attempt.paymentId,
      marketId: attempt.marketId,
      orderId: attempt.orderId,
      money: { amountMinor: attempt.amountMinor, currency: attempt.currency },
      returnUrls: this.returnUrls(attempt.orderId),
      expiresAt: paymentDeadline,
    };
  }

  /**
   * Searches the ORIGINAL provider by `metadata.attempt_id` (no transaction open) and applies what
   * it holds. NONE changes nothing here: only the caller may decide that the attempt is over.
   */
  async lookupAttempt(attemptId: string, source: TransitionSource): Promise<AttemptLookupResult> {
    const attempt = await this.prisma.paymentAttempt.findUnique({ where: { id: attemptId } });
    if (!attempt) return 'INCONCLUSIVE';
    const adapter = this.registry.adapterFor(attempt.providerKey);
    if (!adapter?.findByAttempt) return 'INCONCLUSIVE';
    let lookup: PaymentAttemptLookup;
    try {
      lookup = await adapter.findByAttempt({
        attemptId,
        createdAfter: new Date(attempt.createdAt.getTime() - LOOKUP_CLOCK_SLACK_MS),
      });
    } catch {
      return 'ERROR';
    }
    if (lookup.kind !== 'FOUND') return lookup.kind;
    const outcomes = lookup.outcomes;
    await this.prisma.$transaction((tx) => this.adoptFound(tx, attemptId, outcomes, source));
    await this.expireIfOrderClosed(attemptId);
    return 'FOUND';
  }

  private async adoptFound(
    tx: TransactionClient,
    attemptId: string,
    outcomes: readonly PaymentProviderOutcome[],
    source: TransitionSource,
  ): Promise<void> {
    const { attempt, payment } = await this.lockAttemptChain(tx, attemptId);
    if (outcomes.length > 1) {
      // One attempt must never have two provider objects: a person looks, whatever applies.
      await openCase(tx, {
        kind: 'STATE_CONFLICT',
        attemptId,
        paymentId: payment.id,
        providerConfigId: attempt.providerConfigId,
        status: 'ESCALATED',
        evidence: { type: 'MULTIPLE_PROVIDER_OBJECTS', reason: String(outcomes.length) },
      });
    }
    const rank = ['SUCCEEDED', 'PROCESSING', 'REQUIRES_ACTION', 'EXPIRED'];
    const observations = [...outcomes]
      .sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind))
      .map((o) => this.observationFrom(o, source))
      .filter((o): o is ProviderObservation => o !== null);
    if (observations.length === 0) return;
    if (attempt.status === 'CREATED') {
      // The provider holds an object, so the create was at least sent: A3 before the evidence.
      const ctx = { source, requestId: null };
      await this.moveAttempt(tx, attempt, 'UNKNOWN', {}, 'FOUND_AT_PROVIDER', ctx);
      await this.mirrorObligation(tx, payment, 'UNKNOWN', ctx);
    }
    for (const obs of observations) await this.applyProviderObservation(tx, attemptId, obs);
  }

  /** A session found open for an order that can no longer be paid is ended at the provider. */
  async expireIfOrderClosed(attemptId: string): Promise<void> {
    const open = await this.prisma.$transaction(async (tx) => {
      const attempt = await tx.paymentAttempt.findUnique({ where: { id: attemptId } });
      if (!attempt || attempt.status !== 'REQUIRES_ACTION') return false;
      const order = await this.orders.get().lockOrder(tx, attempt.orderId);
      return !(
        order.status === 'AWAITING_PAYMENT' &&
        order.paymentDeadline &&
        order.now.getTime() < order.paymentDeadline.getTime()
      );
    });
    if (open) await this.expireAttempt(attemptId);
  }

  /**
   * A4/A9 for an attempt the provider holds nothing for: either the metadata search said so when a
   * new attempt is wanted (§12a 1), or two people approved it (§7.4). Never used on a timeout. Does
   * nothing (false) when the attempt moved on or holds a provider reference.
   */
  async endAttemptNotAtProvider(
    tx: TransactionClient,
    attemptId: string,
    how: {
      source: TransitionSource;
      reasonCode: string;
      requestId?: string | null;
      actorId?: string;
    },
  ): Promise<boolean> {
    const { order, attempt, payment } = await this.lockAttemptChain(tx, attemptId);
    if (!['CREATED', 'UNKNOWN', 'PENDING'].includes(attempt.status)) return false;
    if (attempt.providerSessionRef || attempt.providerPaymentRef) return false;
    const ctx = {
      source: how.source,
      requestId: how.requestId ?? null,
      actorId: how.actorId ?? null,
    };
    await this.moveAttempt(
      tx,
      attempt,
      'FAILED',
      { lastFailureCode: how.reasonCode.slice(0, 64) },
      how.reasonCode,
      ctx,
    );
    await this.mirrorObligation(tx, payment, 'FAILED', ctx);
    await this.closeAttemptCases(tx, attemptId);
    if (order.status === 'AWAITING_PAYMENT' && attempt.sequence >= (payment.maxAttempts ?? 1)) {
      await this.orders.get().cancelForPayment(tx, attempt.orderId, 'PAYMENT_FAILED');
    }
    return true;
  }

  private async lockAttemptChain(
    tx: TransactionClient,
    attemptId: string,
  ): Promise<{ order: LockedOrder; attempt: Attempt; payment: Payment }> {
    const first = await tx.paymentAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      select: { orderId: true, paymentId: true },
    });
    const order = await this.orders.get().lockOrder(tx, first.orderId);
    await this.lockPayment(tx, first.paymentId);
    await this.lockAttempt(tx, attemptId);
    return {
      order,
      attempt: await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } }),
      payment: await tx.payment.findUniqueOrThrow({ where: { id: first.paymentId } }),
    };
  }

  private async closeAttemptCases(tx: TransactionClient, attemptId: string): Promise<void> {
    await resolveCases(tx, {
      subjectType: 'ATTEMPT',
      subjectId: attemptId,
      kinds: ['ATTEMPT_CREATE_UNKNOWN', 'ATTEMPT_UNKNOWN'],
      resolution: 'PROVIDER_CONFIRMED',
    });
  }

  // ── 4.2 The one function that applies provider evidence ────────────────────

  /**
   * Applies one provider observation to one attempt, in the caller's transaction. It is the only
   * code that moves an attempt or turns an order into PLACED after payment. Idempotent and
   * forward-only: repeating it, or applying it out of order, never changes the result twice.
   */
  async applyProviderObservation(
    tx: TransactionClient,
    attemptId: string,
    obs: ProviderObservation,
  ): Promise<ApplyResult> {
    const first = await tx.paymentAttempt.findUnique({
      where: { id: attemptId },
      select: { orderId: true, paymentId: true },
    });
    if (!first) {
      throw new DomainError('NOT_FOUND', 'PAYMENT_ATTEMPT_NOT_FOUND', 'Payment attempt not found.');
    }
    await this.orders.get().lockOrder(tx, first.orderId);
    await this.lockPayment(tx, first.paymentId);
    await this.lockAttempt(tx, attemptId);
    const attempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: first.paymentId } });
    return this.applyLocked(tx, attempt, payment, obs);
  }

  /** Same as above for a caller that already holds the order, payment and attempt locks. */
  private async applyLocked(
    tx: TransactionClient,
    attemptIn: Attempt,
    paymentIn: Payment,
    obs: ProviderObservation,
  ): Promise<ApplyResult> {
    let attempt = attemptIn;
    let payment = paymentIn;
    const order = await this.orders.get().lockOrder(tx, attempt.orderId);
    const ctx = {
      source: obs.source,
      requestId: null,
      providerEventId: obs.providerEventId ?? null,
    };
    const decision = decideObservation(attempt.status, obs.kind);

    if (decision.kind === 'STALE') return { outcome: 'STALE', attemptStatus: attempt.status };
    if (decision.kind === 'DUPLICATE')
      return { outcome: 'DUPLICATE', attemptStatus: attempt.status };
    if (decision.kind === 'CONFLICT') {
      await openCase(tx, {
        kind: 'STATE_CONFLICT',
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: attempt.providerConfigId,
        status: 'ESCALATED',
        evidence: {
          type: 'TERMINAL_OBSERVATIONS_DISAGREE',
          reason: `${attempt.status}!=${obs.kind}`,
        },
      });
      return { outcome: 'ANOMALY', attemptStatus: attempt.status };
    }
    if (decision.kind === 'SECOND_CAPTURE') {
      // The same payment reported again is a duplicate; a DIFFERENT provider payment on the same
      // attempt (two hosted sessions both paid) must not be dropped: record it (§12a 2).
      if (!obs.providerPaymentRef || obs.providerPaymentRef === attempt.providerPaymentRef) {
        return { outcome: 'DUPLICATE', attemptStatus: attempt.status };
      }
      await openCase(tx, {
        kind: 'STATE_CONFLICT',
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: attempt.providerConfigId,
        status: 'ESCALATED',
        evidence: {
          type: 'SECOND_PAYMENT',
          ref: obs.providerPaymentRef,
          ...(obs.amountMinor !== undefined ? { amountMinor: obs.amountMinor.toString() } : {}),
          ...(obs.currency ? { currency: obs.currency } : {}),
        },
      });
      return { outcome: 'ANOMALY', attemptStatus: attempt.status };
    }

    const steps = decision.kind === 'APPLY' ? decision.steps : (['CAPTURED'] as const);
    for (const step of steps.slice(0, -1)) {
      attempt = await this.moveAttempt(tx, attempt, step, {}, 'OBSERVATION_BEFORE_SESSION', ctx);
      payment = await this.mirrorObligation(tx, payment, step, ctx);
    }
    const target = steps[steps.length - 1]!;
    const refs = {
      providerSessionRef: attempt.providerSessionRef ?? obs.providerSessionRef ?? null,
      providerPaymentRef: attempt.providerPaymentRef ?? obs.providerPaymentRef ?? null,
    };

    if (target === 'CAPTURED') {
      const captured = await this.applyCapture(
        tx,
        attempt,
        payment,
        order,
        obs,
        decision.kind === 'LATE_CAPTURE',
        refs,
        ctx,
      );
      if (captured.attemptStatus === 'CAPTURED') await this.closeAttemptCases(tx, attempt.id);
      return captured;
    }
    attempt = await this.moveAttempt(
      tx,
      attempt,
      target,
      {
        ...refs,
        ...(obs.failureCode ? { lastFailureCode: obs.failureCode.slice(0, 64) } : {}),
        ...(obs.actionUrl ? { actionUrl: obs.actionUrl } : {}),
        ...(obs.actionExpiresAt ? { actionExpiresAt: obs.actionExpiresAt } : {}),
      },
      `PROVIDER_${obs.kind}`,
      ctx,
    );
    payment = await this.mirrorObligation(tx, payment, target, ctx);
    await this.closeAttemptCases(tx, attempt.id);
    const port = this.orders.get();
    if (
      order.status === 'AWAITING_PAYMENT' &&
      target === 'EXPIRED' &&
      order.paymentDeadline &&
      order.now.getTime() >= order.paymentDeadline.getTime()
    ) {
      // §4.4 step 1: the provider confirmed the session over after the deadline.
      await port.cancelForPayment(tx, attempt.orderId, 'PAYMENT_EXPIRED');
    } else if (
      order.status === 'AWAITING_PAYMENT' &&
      target === 'FAILED' &&
      attempt.sequence >= (payment.maxAttempts ?? 1)
    ) {
      // O8: the attempt limit is reached and the last attempt ended unsuccessfully.
      await port.cancelForPayment(tx, attempt.orderId, 'PAYMENT_FAILED');
    }
    return { outcome: 'APPLIED', attemptStatus: attempt.status };
  }

  private async applyCapture(
    tx: TransactionClient,
    attempt: Attempt,
    payment: Payment,
    order: LockedOrder,
    obs: ProviderObservation,
    attemptEnded: boolean,
    refs: { providerSessionRef: string | null; providerPaymentRef: string | null },
    ctx: { source: TransitionSource; requestId: string | null; providerEventId: string | null },
  ): Promise<ApplyResult> {
    if (obs.amountMinor === undefined || obs.amountMinor <= 0n) {
      // Cannot record money without an amount: keep the evidence, change nothing.
      await openCase(tx, {
        kind: 'AMOUNT_MISMATCH',
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: attempt.providerConfigId,
        status: 'ESCALATED',
        evidence: { type: 'CAPTURE_WITHOUT_AMOUNT', ref: obs.providerPaymentRef ?? null },
      });
      return { outcome: 'ANOMALY', attemptStatus: attempt.status };
    }
    const amountMinor = obs.amountMinor;
    const m = obs.metadata;
    const identityOk =
      m?.attemptId === attempt.id &&
      m.paymentId === payment.id &&
      m.orderId === attempt.orderId &&
      m.marketId === attempt.marketId &&
      obs.livemode === (attempt.providerMode === 'PRODUCTION') &&
      (attempt.providerAccountRef === null || obs.account === attempt.providerAccountRef) &&
      obs.currency?.toUpperCase() === attempt.currency;
    const decision = decideCapture({
      identityOk,
      amountMinor,
      attemptAmountMinor: attempt.amountMinor,
      primaryExists: payment.primaryAttemptId !== null,
      attemptEnded,
      obligation: payment.status as ObligationStatus,
      orderStatus: order.status,
    });
    const feeUsable = obs.fee !== undefined && obs.fee.currency.toUpperCase() === attempt.currency;
    const evidenceRef = obs.providerPaymentRef ?? null;

    if (decision.role === 'UNAPPLIED') {
      // Recorded on the attempt and in a case; the order and the obligation are never touched.
      // Its ledger lines (P10/P11a) and automatic refund follow below (S4).
      const moved = await this.moveAttempt(
        tx,
        attempt,
        'CAPTURED',
        {
          ...refs,
          capturedMinor: amountMinor,
          captureRole: 'UNAPPLIED',
          ...(feeUsable ? { feeMinor: obs.fee!.amountMinor, feeCurrency: attempt.currency } : {}),
        },
        `UNAPPLIED_${decision.reason}`,
        ctx,
      );
      await openCase(tx, {
        kind: decision.caseKind,
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: attempt.providerConfigId,
        status: 'ESCALATED',
        evidence: {
          type: 'UNAPPLIED_CAPTURE',
          ref: evidenceRef,
          amountMinor: amountMinor.toString(),
          currency: attempt.currency,
          reason: decision.reason,
        },
      });
      if (obs.fee && !feeUsable) {
        await openCase(tx, {
          kind: 'FEE_CURRENCY_MISMATCH',
          attemptId: attempt.id,
          paymentId: payment.id,
          providerConfigId: attempt.providerConfigId,
          status: 'OPEN',
          evidence: {
            type: 'FEE_CURRENCY',
            currency: obs.fee.currency,
            amountMinor: obs.fee.amountMinor.toString(),
          },
        });
      }
      if (obs.currency !== undefined && obs.currency.toUpperCase() !== attempt.currency) {
        // No FX engine (D-004): neither booked nor refunded automatically. Finance decides.
        await openCase(tx, {
          kind: decision.caseKind,
          attemptId: attempt.id,
          paymentId: payment.id,
          providerConfigId: attempt.providerConfigId,
          status: 'ESCALATED',
          evidence: {
            type: 'UNAPPLIED_FOREIGN_CURRENCY',
            ref: evidenceRef,
            currency: obs.currency.toUpperCase(),
            amountMinor: amountMinor.toString(),
          },
        });
      } else {
        await this.refunds.refundUnapplied(
          tx,
          { order, payment, attempt: moved },
          {
            identified: decision.reason === 'LATE_CAPTURE' || decision.reason === 'SECOND_CAPTURE',
          },
        );
      }
      return { outcome: 'ANOMALY', attemptStatus: 'CAPTURED', captureRole: 'UNAPPLIED' };
    }

    // PRIMARY (O6): attempt, obligation, order and ledger change together.
    const captured = await this.moveAttempt(
      tx,
      attempt,
      'CAPTURED',
      {
        ...refs,
        capturedMinor: amountMinor,
        captureRole: 'PRIMARY',
        ...(feeUsable ? { feeMinor: obs.fee!.amountMinor, feeCurrency: attempt.currency } : {}),
      },
      'CAPTURE_APPLIED',
      ctx,
    );
    const updated = await tx.payment.updateMany({
      where: { id: payment.id, version: payment.version },
      data: {
        status: 'CAPTURED',
        capturedMinor: amountMinor,
        primaryAttemptId: attempt.id,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1)
      throw conflict('PAYMENT_STATE_CONFLICT', 'The payment changed. Try again.');
    await recordTransition(tx, {
      subjectType: 'PAYMENT',
      subjectId: payment.id,
      paymentId: payment.id,
      from: payment.status,
      to: 'CAPTURED',
      actor: { type: 'PROVIDER' },
      source: ctx.source,
      reasonCode: 'CAPTURE_APPLIED',
      providerEventId: ctx.providerEventId,
    });
    await this.orders.get().markPaid(tx, attempt.orderId);
    await this.postings.postCaptured(tx, {
      attemptId: attempt.id,
      paymentId: payment.id,
      orderId: attempt.orderId,
      marketId: attempt.marketId,
      currency: attempt.currency,
      capturedMinor: amountMinor,
      feeMinor: feeUsable ? obs.fee!.amountMinor : null,
    });
    if (obs.fee && !feeUsable) {
      // No FX engine (D-004): a fee in another currency is never posted.
      await openCase(tx, {
        kind: 'FEE_CURRENCY_MISMATCH',
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: attempt.providerConfigId,
        status: 'OPEN',
        evidence: {
          type: 'FEE_CURRENCY',
          currency: obs.fee.currency,
          amountMinor: obs.fee.amountMinor.toString(),
        },
      });
    }
    await this.outbox.append(tx, {
      eventType: 'payment.captured',
      aggregateType: 'payment',
      aggregateId: payment.id,
      payload: { orderId: attempt.orderId, paymentId: payment.id, attemptId: attempt.id },
    });
    return { outcome: 'APPLIED', attemptStatus: captured.status, captureRole: 'PRIMARY' };
  }

  // ── Row movers (conditional updates + history) ─────────────────────────────

  private async moveAttempt(
    tx: TransactionClient,
    attempt: Attempt,
    to: AttemptStatus,
    data: {
      providerSessionRef?: string | null;
      providerPaymentRef?: string | null;
      actionUrl?: string | null;
      actionExpiresAt?: Date | null;
      lastFailureCode?: string;
      capturedMinor?: bigint;
      captureRole?: 'PRIMARY' | 'UNAPPLIED';
      feeMinor?: bigint;
      feeCurrency?: string;
    },
    reasonCode: string,
    ctx: TransitionContext,
  ): Promise<Attempt> {
    const terminal = isTerminalAttempt(to);
    const result = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: attempt.status, version: attempt.version },
      data: {
        ...data,
        status: to,
        version: { increment: 1 },
        ...(terminal ? { actionUrl: null } : {}),
      },
    });
    if (result.count !== 1) {
      throw conflict('PAYMENT_STATE_CONFLICT', 'The payment changed at the same time. Try again.');
    }
    await recordTransition(tx, {
      subjectType: 'ATTEMPT',
      subjectId: attempt.id,
      paymentId: attempt.paymentId,
      from: attempt.status,
      to,
      actor: {
        type:
          ctx.source === 'API' || ctx.source === 'ADMIN'
            ? 'USER'
            : ctx.source === 'SYSTEM'
              ? 'SYSTEM'
              : 'PROVIDER',
        id: ctx.actorId ?? null,
      },
      source: ctx.source,
      reasonCode,
      providerEventId: ctx.providerEventId ?? null,
      requestId: ctx.requestId ?? null,
    });
    return tx.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
  }

  /** The obligation mirrors its live attempt (O2–O4, O3). Returns the (possibly new) row. */
  private async mirrorObligation(
    tx: TransactionClient,
    payment: Payment,
    attemptTo: AttemptStatus,
    ctx: TransitionContext,
  ): Promise<Payment> {
    const target = obligationAfterAttempt(attemptTo, payment.status as ObligationStatus);
    if (!target) return payment;
    const result = await tx.payment.updateMany({
      where: { id: payment.id, status: payment.status, version: payment.version },
      data: { status: target, version: { increment: 1 } },
    });
    if (result.count !== 1) {
      throw conflict('PAYMENT_STATE_CONFLICT', 'The payment changed at the same time. Try again.');
    }
    await recordTransition(tx, {
      subjectType: 'PAYMENT',
      subjectId: payment.id,
      paymentId: payment.id,
      from: payment.status,
      to: target,
      actor: {
        type: ctx.source === 'SYSTEM' ? 'SYSTEM' : ctx.source === 'ADMIN' ? 'USER' : 'PROVIDER',
        id: ctx.actorId ?? null,
      },
      source: ctx.source,
      reasonCode: `ATTEMPT_${attemptTo}`,
      providerEventId: ctx.providerEventId ?? null,
      requestId: ctx.requestId ?? null,
    });
    return tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
  }

  // ── 4.3 The order ended ────────────────────────────────────────────────────

  /**
   * Called by ordering inside `OrderLifecycle.apply`, after it locked and moved the order. Voids or
   * expires an open obligation; for captured money it creates the automatic refund. It NEVER throws
   * for money that was already captured: a throw would block the D-006 expiry job forever, so a
   * failure leaves a `REFUND_PENDING_S4` case that the backfill converts.
   */
  async onOrderClosed(
    tx: TransactionClient,
    orderId: string,
    cause: { to: string; reasonCode: string | null },
  ): Promise<void> {
    const found = await tx.payment.findFirst({ where: { orderId, method: 'ONLINE' } });
    if (!found) return;
    await this.lockPayment(tx, found.id);
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
    const reason = cause.reasonCode ?? cause.to;
    if (payment.status === 'CAPTURED') {
      // The money is refunded in this very transaction (never throws; see RefundsService).
      await this.refunds.refundOnOrderClosed(tx, payment, cause);
      return;
    }
    if (!OPEN_OBLIGATION_STATUSES.includes(payment.status as ObligationStatus)) return;
    const status = payment.status as ObligationStatus;
    let target: ObligationStatus = 'VOIDED';
    if (reason === 'PAYMENT_EXPIRED' && status !== 'AUTHORIZED') target = 'EXPIRED';
    if (reason === 'PAYMENT_FAILED' && (status === 'PENDING' || status === 'REQUIRES_ACTION')) {
      target = 'FAILED';
    }
    const result = await tx.payment.updateMany({
      where: { id: payment.id, status: payment.status, version: payment.version },
      data: { status: target, statusReason: reason.slice(0, 64), version: { increment: 1 } },
    });
    if (result.count !== 1) {
      throw conflict('PAYMENT_STATE_CONFLICT', 'The payment changed at the same time. Try again.');
    }
    await recordTransition(tx, {
      subjectType: 'PAYMENT',
      subjectId: payment.id,
      paymentId: payment.id,
      from: payment.status,
      to: target,
      actor: { type: 'SYSTEM' },
      source: 'SYSTEM',
      reasonCode: `ORDER_${reason}`.slice(0, 64),
    });
    // The live attempt keeps its state: a provider-side end is confirmed later; an ambiguous
    // attempt stays ambiguous and its case continues (never switched or guessed).
    const live = await tx.paymentAttempt.findFirst({
      where: {
        paymentId: payment.id,
        status: { in: ['CREATED', 'REQUIRES_ACTION', 'PENDING', 'AUTHORIZED', 'UNKNOWN'] },
      },
    });
    if (live) {
      if (live.status === 'REQUIRES_ACTION') await this.requestExpire(tx, live.id);
      else {
        await openCase(tx, {
          kind:
            live.status === 'CREATED' || !live.providerSessionRef
              ? 'ATTEMPT_CREATE_UNKNOWN'
              : 'ATTEMPT_UNKNOWN',
          attemptId: live.id,
          paymentId: payment.id,
          providerConfigId: live.providerConfigId,
          status: 'OPEN',
          evidence: { type: 'ORDER_CLOSED_WITH_LIVE_ATTEMPT', reason },
        });
      }
    }
    await this.outbox.append(tx, {
      eventType:
        target === 'EXPIRED'
          ? 'payment.expired'
          : target === 'FAILED'
            ? 'payment.failed'
            : 'payment.voided',
      aggregateType: 'payment',
      aggregateId: payment.id,
      payload: { orderId, paymentId: payment.id },
    });
  }

  // ── 4.6 Online amendments ──────────────────────────────────────────────────

  /**
   * Ordering created a revision of a paid order (it holds the order lock): refund the payable
   * difference in the same transaction. Fails closed when there is no captured payment.
   */
  async onRevisionApproved(
    tx: TransactionClient,
    orderId: string,
    revisionId: string,
    newPayableMinor: bigint,
  ): Promise<void> {
    const found = await tx.payment.findFirst({ where: { orderId, method: 'ONLINE' } });
    if (found) await this.lockPayment(tx, found.id);
    const payment = found && (await tx.payment.findUniqueOrThrow({ where: { id: found.id } }));
    if (!payment || payment.status !== 'CAPTURED' || !payment.primaryAttemptId) {
      throw conflict('PAYMENT_STATE_CONFLICT', 'This order has no captured payment to adjust.');
    }
    await this.refunds.refundOnRevision(tx, payment.primaryAttemptId, revisionId, newPayableMinor);
  }

  /**
   * What closing this online order did to its money, for the staff cancellation record (D-007).
   * Read after `onOrderClosed`, in the same transaction.
   */
  async closingConsequence(tx: TransactionClient, orderId: string): Promise<ClosingConsequence> {
    const payment = await tx.payment.findFirst({ where: { orderId, method: 'ONLINE' } });
    if (!payment) return 'PENDING_RECONCILIATION';
    if (payment.status === 'CAPTURED') {
      const refunded = await tx.refund.count({ where: { triggerKey: `order-closed:${orderId}` } });
      if (refunded > 0) return 'REFUND_REQUESTED';
      // No closing refund: it failed to be created, or an earlier refund of this order FAILED and
      // already holds the liability. Either way a person or the backfill still has to act.
      return 'PENDING_RECONCILIATION';
    }
    const open = await tx.paymentReconciliationCase.count({
      where: {
        paymentId: payment.id,
        status: { not: 'RESOLVED' },
        kind: { in: ['ATTEMPT_CREATE_UNKNOWN', 'ATTEMPT_UNKNOWN'] },
      },
    });
    return open > 0 ? 'PENDING_RECONCILIATION' : 'VOIDED';
  }

  /** Appends `payment.attempt_expire_requested` once per attempt (de-duplicated on the row). */
  async requestExpire(tx: TransactionClient, attemptId: string): Promise<boolean> {
    const marked = await tx.paymentAttempt.updateMany({
      where: { id: attemptId, status: 'REQUIRES_ACTION', expireRequestedAt: null },
      data: { expireRequestedAt: new Date() },
    });
    if (marked.count !== 1) return false;
    await this.outbox.append(tx, {
      eventType: 'payment.attempt_expire_requested',
      aggregateType: 'payment_attempt',
      aggregateId: attemptId,
      payload: { attemptId },
    });
    return true;
  }

  // ── External provider reads and expiry (never inside a transaction) ───────

  /** Provider read of a live attempt, applied through the one function (`payments.attempt-sync`). */
  async syncAttempt(
    attemptId: string,
    source: TransitionSource = 'SYNC',
  ): Promise<ApplyResult | null> {
    const attempt = await this.prisma.paymentAttempt.findUnique({ where: { id: attemptId } });
    if (!attempt || !isLiveAttempt(attempt.status) || !attempt.providerSessionRef) return null;
    const adapter = this.registry.adapterFor(attempt.providerKey);
    if (!adapter) return null;
    let outcome: PaymentProviderOutcome;
    try {
      outcome = await adapter.status({
        providerPaymentId: attempt.providerPaymentRef ?? '',
        providerSessionRef: attempt.providerSessionRef,
      });
    } catch {
      return null; // a failed read changes nothing; the next sync or the sweep retries
    }
    const obs = this.observationFrom(outcome, source);
    if (!obs) return null;
    return this.prisma.$transaction((tx) => this.applyProviderObservation(tx, attemptId, obs));
  }

  /** `payments.attempt-expire`: end an unpaid hosted session at the provider, then apply the answer. */
  async expireAttempt(attemptId: string): Promise<ApplyResult | null> {
    const attempt = await this.prisma.paymentAttempt.findUnique({ where: { id: attemptId } });
    if (!attempt || attempt.status !== 'REQUIRES_ACTION' || !attempt.providerSessionRef)
      return null;
    const adapter = this.registry.adapterFor(attempt.providerKey);
    if (!adapter) return null;
    let outcome: PaymentProviderOutcome | null;
    try {
      outcome = await adapter.expire({
        attemptId,
        idempotencyKey: providerOperationKey('expire', attemptId),
        paymentId: attempt.paymentId,
        marketId: attempt.marketId,
        money: { amountMinor: attempt.amountMinor, currency: attempt.currency },
        providerSessionRef: attempt.providerSessionRef,
      });
    } catch {
      outcome = null;
    }
    const obs = outcome ? this.observationFrom(outcome, 'SYSTEM') : null;
    if (obs) {
      return this.prisma.$transaction((tx) => this.applyProviderObservation(tx, attemptId, obs));
    }
    // Ambiguous (A11): the attempt becomes UNKNOWN and its case continues; never FAILED by guess.
    await this.prisma.$transaction(async (tx) => {
      await this.orders.get().lockOrder(tx, attempt.orderId);
      await this.lockPayment(tx, attempt.paymentId);
      await this.lockAttempt(tx, attemptId);
      const a = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      if (a.status !== 'REQUIRES_ACTION') return;
      const p = await tx.payment.findUniqueOrThrow({ where: { id: a.paymentId } });
      const ctx = { source: 'SYSTEM' as const, requestId: null };
      await this.moveAttempt(tx, a, 'UNKNOWN', {}, 'EXPIRE_OUTCOME_UNKNOWN', ctx);
      await this.mirrorObligation(tx, p, 'UNKNOWN', ctx);
      await openCase(tx, {
        kind: 'ATTEMPT_UNKNOWN',
        attemptId,
        paymentId: p.id,
        providerConfigId: a.providerConfigId,
        status: 'OPEN',
        evidence: { type: 'EXPIRE_OUTCOME_UNKNOWN' },
      });
    });
    return null;
  }

  /** Maps a provider answer to an observation; null when it is not definitive evidence. */
  observationFrom(
    outcome: PaymentProviderOutcome,
    source: TransitionSource,
  ): ProviderObservation | null {
    switch (outcome.kind) {
      case 'SUCCEEDED':
        return outcome.capture
          ? {
              kind: 'CAPTURED',
              source,
              amountMinor: outcome.capture.amountMinor,
              currency: outcome.capture.currency,
              providerPaymentRef: outcome.providerPaymentId,
              metadata: outcome.capture.metadata,
              livemode: outcome.capture.livemode,
              account: outcome.capture.account,
              ...(outcome.capture.fee ? { fee: outcome.capture.fee } : {}),
            }
          : { kind: 'PENDING', source, providerPaymentRef: outcome.providerPaymentId };
      case 'REQUIRES_ACTION':
        return {
          kind: 'REQUIRES_ACTION',
          source,
          providerPaymentRef: outcome.providerPaymentId,
          ...(outcome.providerSessionRef ? { providerSessionRef: outcome.providerSessionRef } : {}),
          actionUrl: outcome.actionUrl,
          ...(outcome.actionExpiresAt ? { actionExpiresAt: outcome.actionExpiresAt } : {}),
        };
      case 'PROCESSING':
        return { kind: 'PENDING', source, providerPaymentRef: outcome.providerPaymentId };
      case 'EXPIRED':
        return { kind: 'EXPIRED', source };
      default:
        // A decline inside hosted checkout does not fail the attempt; UNKNOWN is not evidence.
        return null;
    }
  }

  // ── 4.1 step 4: the customer's payment status ──────────────────────────────

  /**
   * Own order only (404 otherwise). Never takes a success claim from the browser and never
   * returns the hosted URL. A live attempt may queue a rate-limited provider read.
   */
  async customerView(orderId: string, customerId: string): Promise<OnlinePaymentView> {
    return this.prisma.$transaction(async (tx) => {
      const owner = await this.orders.get().customerOf(tx, orderId);
      if (owner !== customerId) throw notFound();
      const payment = await tx.payment.findFirst({ where: { orderId, method: 'ONLINE' } });
      if (!payment) {
        throw new DomainError(
          'NOT_FOUND',
          'PAYMENT_NOT_FOUND',
          'This order has no online payment.',
        );
      }
      const attempt = await tx.paymentAttempt.findFirst({
        where: { paymentId: payment.id },
        orderBy: { sequence: 'desc' },
      });
      const attemptCount = await tx.paymentAttempt.count({ where: { paymentId: payment.id } });
      if (attempt && isLiveAttempt(attempt.status) && attempt.providerSessionRef) {
        const marked = await tx.paymentAttempt.updateMany({
          where: {
            id: attempt.id,
            OR: [
              { syncRequestedAt: null },
              { syncRequestedAt: { lt: new Date(Date.now() - SYNC_MIN_INTERVAL_SECONDS * 1000) } },
            ],
          },
          data: { syncRequestedAt: new Date() },
        });
        if (marked.count === 1) {
          await this.outbox.append(tx, {
            eventType: 'payment.sync_requested',
            aggregateType: 'payment_attempt',
            aggregateId: attempt.id,
            payload: { attemptId: attempt.id },
          });
        }
      }
      return {
        paymentId: payment.id,
        status: payment.status,
        currency: payment.currency,
        amountMinor: payment.expectedMinor.toString(),
        capturedMinor: payment.capturedMinor.toString(),
        paymentDeadline: payment.paymentDeadline,
        attemptsRemaining: Math.max(0, (payment.maxAttempts ?? 0) - attemptCount),
        attempt: attempt
          ? {
              id: attempt.id,
              sequence: attempt.sequence,
              status: attempt.status,
              sessionExpiresAt: attempt.actionExpiresAt,
              failureCode: attempt.lastFailureCode,
            }
          : null,
      };
    });
  }

  // ── Locks ───────────────────────────────────────────────────────────────────

  private async lockPayment(tx: TransactionClient, paymentId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
  }

  private async lockAttempt(tx: TransactionClient, attemptId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${attemptId}::uuid FOR UPDATE`;
  }
}
