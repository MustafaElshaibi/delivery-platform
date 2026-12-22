import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import {
  isCheckableKind,
  isRecheckableKind,
  notFoundRefusal,
  type CheckResult,
  type RecordedCheck,
} from '../domain/reconciliation.js';
import { OnlinePaymentsService } from './online-payments.service.js';
import { recordTransition } from './payment-records.js';
import { ReconciliationService, type CheckReport } from './reconciliation.service.js';
import { RefundsService } from './refunds.service.js';
import {
  CAPPED_PAGE_SIZE,
  Paged,
  pageOfRows,
  unknownCursor,
} from '../../../platform/http/paging.js';

/** A person may not ask the provider about one case more often than this. */
const RECHECK_MIN_INTERVAL_SECONDS = 10;

export type CaseStatus = 'OPEN' | 'ESCALATED' | 'RESOLUTION_PROPOSED' | 'RESOLVED';

export interface PaymentCaseView {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  paymentId: string | null;
  orderId: string | null;
  marketId: string | null;
  status: CaseStatus;
  resolution: string | null;
  checkCount: number;
  nextCheckAt: Date;
  firstSeenAt: Date;
  escalatedAt: Date | null;
  proposedBy: string | null;
  proposedAt: Date | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  version: number;
}

export interface PaymentCaseDetail extends PaymentCaseView {
  /** Sanitized snapshots: ids, states, codes and amounts only. */
  evidence: unknown;
  resolutionEvidence: unknown;
  payment: {
    status: string;
    currency: string;
    expectedMinor: string;
    capturedMinor: string;
  } | null;
  attempt: {
    id: string;
    status: string;
    providerKey: string;
    amountMinor: string;
    capturedMinor: string;
    refundReservedMinor: string;
    refundedMinor: string;
    providerSessionRef: string | null;
    providerPaymentRef: string | null;
  } | null;
  refund: {
    id: string;
    status: string;
    amountMinor: string;
    providerRefundRef: string | null;
  } | null;
}

export interface RecheckResult {
  result: CheckResult;
  case: PaymentCaseDetail;
}

type Actor = { principal: Principal; ctx: RequestContext };
type CaseRow = NonNullable<
  Awaited<ReturnType<TransactionClient['paymentReconciliationCase']['findUnique']>>
> & { payment?: { orderId: string; marketId: string } | null };

const notFound = () =>
  new DomainError('NOT_FOUND', 'PAYMENT_CASE_NOT_FOUND', 'This payment case does not exist.');
const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);
const fourEyes = () =>
  new DomainError(
    'FORBIDDEN',
    'FOUR_EYES_REQUIRED',
    'A different person must decide this proposal.',
  );

const REFUSALS: Record<string, string> = {
  CASE_NOT_ESCALATED: 'Only an escalated case can be proposed as not found.',
  CASE_TOO_YOUNG: 'This case is too recent to be declared not found.',
  CASE_NOT_ENOUGH_NOT_FOUND_CHECKS:
    'Not enough separate checks, at least an hour apart, have found nothing yet.',
};

function view(c: CaseRow): PaymentCaseView {
  return {
    id: c.id,
    kind: c.kind,
    subjectType: c.subjectType,
    subjectId: c.subjectId,
    paymentId: c.paymentId,
    orderId: c.payment?.orderId ?? null,
    marketId: c.payment?.marketId ?? null,
    status: c.status as CaseStatus,
    resolution: c.resolution,
    checkCount: c.checkCount,
    nextCheckAt: c.nextCheckAt,
    firstSeenAt: c.firstSeenAt,
    escalatedAt: c.escalatedAt,
    proposedBy: c.proposedBy,
    proposedAt: c.proposedAt,
    resolvedBy: c.resolvedBy,
    resolvedAt: c.resolvedAt,
    version: c.version,
  };
}

/** The recorded checks of a case, oldest first. */
function checksOf(evidence: unknown): RecordedCheck[] {
  if (!Array.isArray(evidence)) return [];
  return evidence.flatMap((e) => {
    const entry = e as { type?: string; result?: CheckResult; at?: string };
    return entry.type === 'CHECK' && entry.result && entry.at
      ? [{ result: entry.result, at: new Date(entry.at) }]
      : [];
  });
}

/**
 * The admin queue of reconciliation cases (ADR-0036 §7.3, §7.4). A recheck applies only what the
 * provider answers. The single manual resolution is "not found at the provider": two different
 * people, a minimum age, repeated not-found checks and a fresh one each time. No route here can
 * mark anything captured or succeeded.
 */
@Injectable()
export class PaymentCaseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reconciliation: ReconciliationService,
    private readonly online: OnlinePaymentsService,
    private readonly refunds: RefundsService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * `newest` (the default): latest first seen first. `queue`: what is not resolved, the longest
   * known first. Both order by the unchanging `firstSeenAt`, so a status change between two pages
   * neither repeats nor skips a case.
   */
  async list(filter: {
    status?: CaseStatus;
    kind?: string;
    marketId?: string;
    orderId?: string;
    sort?: 'newest' | 'queue';
    cursor?: string;
    limit?: number;
  }): Promise<Paged<PaymentCaseView>> {
    const { status, kind, marketId, orderId, cursor, limit = CAPPED_PAGE_SIZE } = filter;
    const queue = filter.sort === 'queue';
    const direction = queue ? 'asc' : 'desc';
    const after = cursor
      ? await this.prisma.paymentReconciliationCase.findUnique({
          where: { id: cursor },
          select: { id: true, firstSeenAt: true },
        })
      : null;
    if (cursor && !after) throw unknownCursor();
    const past = queue ? 'gt' : 'lt';
    const rows = await this.prisma.paymentReconciliationCase.findMany({
      where: {
        AND: [
          {
            ...(status ? { status } : {}),
            ...(kind ? { kind } : {}),
            ...(marketId || orderId
              ? { payment: { ...(marketId ? { marketId } : {}), ...(orderId ? { orderId } : {}) } }
              : {}),
          },
          queue ? { status: { not: 'RESOLVED' } } : {},
          after
            ? {
                OR: [
                  { firstSeenAt: { [past]: after.firstSeenAt } },
                  { firstSeenAt: after.firstSeenAt, id: { [past]: after.id } },
                ],
              }
            : {},
        ],
      },
      include: { payment: { select: { orderId: true, marketId: true } } },
      orderBy: [{ firstSeenAt: direction }, { id: direction }],
      take: limit + 1,
    });
    return pageOfRows(rows, limit, view);
  }

  async detail(id: string): Promise<PaymentCaseDetail> {
    const row = await this.prisma.paymentReconciliationCase.findUnique({
      where: { id },
      include: { payment: true },
    });
    if (!row) throw notFound();
    const refund =
      row.subjectType === 'REFUND'
        ? await this.prisma.refund.findUnique({ where: { id: row.subjectId } })
        : null;
    const attemptId = row.subjectType === 'ATTEMPT' ? row.subjectId : refund?.attemptId;
    const attempt = attemptId
      ? await this.prisma.paymentAttempt.findUnique({ where: { id: attemptId } })
      : null;
    return {
      ...view(row),
      evidence: row.evidence,
      resolutionEvidence: row.resolutionEvidence,
      payment: row.payment
        ? {
            status: row.payment.status,
            currency: row.payment.currency,
            expectedMinor: row.payment.expectedMinor.toString(),
            capturedMinor: row.payment.capturedMinor.toString(),
          }
        : null,
      // The hosted page URL is never part of an admin view.
      attempt: attempt
        ? {
            id: attempt.id,
            status: attempt.status,
            providerKey: attempt.providerKey,
            amountMinor: attempt.amountMinor.toString(),
            capturedMinor: attempt.capturedMinor.toString(),
            refundReservedMinor: attempt.refundReservedMinor.toString(),
            refundedMinor: attempt.refundedMinor.toString(),
            providerSessionRef: attempt.providerSessionRef,
            providerPaymentRef: attempt.providerPaymentRef,
          }
        : null,
      refund: refund
        ? {
            id: refund.id,
            status: refund.status,
            amountMinor: refund.amountMinor.toString(),
            providerRefundRef: refund.providerRefundRef,
          }
        : null,
    };
  }

  /** §7.3: the same check the job runs, now. The outcome comes only from the provider. */
  async recheck(id: string, actor: Actor): Promise<RecheckResult> {
    const row = await this.load(id);
    this.assertCheckable(row, isRecheckableKind);
    const last = [...(row.evidence as { type?: string; source?: string; at?: string }[])]
      .reverse()
      .find((e) => e.type === 'CHECK' && e.source === 'ADMIN');
    if (last?.at && Date.now() - Date.parse(last.at) < RECHECK_MIN_INTERVAL_SECONDS * 1000) {
      throw new DomainError(
        'RATE_LIMITED',
        'CASE_CHECKED_RECENTLY',
        'This case was just checked. Wait a few seconds.',
      );
    }
    const report = await this.freshCheck(id);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.principal.userId,
      action: 'payments.case_recheck',
      resourceType: 'payment_reconciliation_case',
      resourceId: id,
      requestId: actor.ctx.requestId ?? null,
      metadata: { result: report.result, resolved: report.resolved },
    });
    return { result: report.result, case: await this.detail(id) };
  }

  propose(
    id: string,
    input: { expectedVersion: number; resolution: 'PROVIDER_NOT_FOUND'; note: string },
    key: string,
    actor: Actor,
  ): Promise<PaymentCaseDetail> {
    return this.once(actor, 'propose-resolution', id, key, input, async () => {
      const row = await this.load(id);
      this.assertVersion(row, input.expectedVersion);
      if (row.status === 'RESOLUTION_PROPOSED') {
        throw conflict('CASE_ALREADY_PROPOSED', 'This case already has a proposal.');
      }
      await this.assertNotFoundAllowed(row, row.status === 'ESCALATED');
      const report = await this.confirmStillNotFound(id);
      return async (tx) => {
        const current = await this.lockCase(tx, id);
        this.assertVersion(current, report.version);
        if (current.status !== 'ESCALATED') {
          throw conflict('CASE_NOT_ESCALATED', REFUSALS['CASE_NOT_ESCALATED']!);
        }
        await tx.paymentReconciliationCase.update({
          where: { id },
          data: {
            status: 'RESOLUTION_PROPOSED',
            proposedBy: actor.principal.userId,
            proposedAt: new Date(),
            version: { increment: 1 },
          },
        });
        await this.record(tx, current, 'RESOLUTION_PROPOSED', 'NOT_FOUND_PROPOSED', actor, {
          note: input.note.trim(),
        });
      };
    });
  }

  approve(
    id: string,
    input: { expectedVersion: number; note?: string },
    key: string,
    actor: Actor,
  ): Promise<PaymentCaseDetail> {
    return this.once(actor, 'approve-resolution', id, key, input, async () => {
      const row = await this.load(id);
      this.assertDecidable(row, actor);
      this.assertVersion(row, input.expectedVersion);
      await this.assertNotFoundAllowed(row, true);
      // The approval cannot be undone, so the provider is asked once more.
      const report = await this.confirmStillNotFound(id);
      return (tx) => this.approveInTx(tx, row, report, input.note, actor);
    });
  }

  reject(
    id: string,
    input: { expectedVersion: number; note: string },
    key: string,
    actor: Actor,
  ): Promise<PaymentCaseDetail> {
    return this.once(actor, 'reject-resolution', id, key, input, async () => {
      return async (tx) => {
        const current = await this.lockCase(tx, id);
        this.assertDecidable(current, actor);
        this.assertVersion(current, input.expectedVersion);
        await tx.paymentReconciliationCase.update({
          where: { id },
          data: {
            status: 'ESCALATED',
            proposedBy: null,
            proposedAt: null,
            version: { increment: 1 },
          },
        });
        await this.record(tx, current, 'ESCALATED', 'NOT_FOUND_REJECTED', actor, {
          note: input.note.trim(),
        });
      };
    });
  }

  private async approveInTx(
    tx: TransactionClient,
    seen: CaseRow,
    report: CheckReport,
    note: string | undefined,
    actor: Actor,
  ): Promise<void> {
    // Lock order: order → payment → attempt → refund → case.
    const chain =
      seen.subjectType === 'REFUND'
        ? await this.refunds.lockChainForRefund(tx, seen.subjectId)
        : await this.refunds.lockChainForAttempt(tx, seen.subjectId);
    const current = await this.lockCase(tx, seen.id);
    this.assertDecidable(current, actor);
    this.assertVersion(current, report.version);
    const userId = actor.principal.userId;
    const now = chain.order.now;
    // The case is closed FIRST, so the state change below cannot close it as provider-confirmed.
    await tx.paymentReconciliationCase.update({
      where: { id: current.id },
      data: {
        status: 'RESOLVED',
        resolution: 'PROVIDER_NOT_FOUND',
        resolvedBy: userId,
        resolvedAt: now,
        resolutionEvidence: {
          type: 'PROVIDER_NOT_FOUND',
          proposedBy: current.proposedBy,
          approvedBy: userId,
          notFoundChecks: checksOf(current.evidence).filter((c) => c.result === 'NOT_FOUND').length,
          at: now.toISOString(),
        },
        version: { increment: 1 },
      },
    });
    await this.record(tx, current, 'RESOLVED', 'NOT_FOUND_APPROVED', actor, {
      ...(note ? { note: note.trim() } : {}),
    });
    if (current.subjectType === 'REFUND') {
      // R4: the reserve is released, the liability stays and a REFUND_FAILED case opens.
      const applied = await this.refunds.applyObservation(tx, current.subjectId, {
        kind: 'FAILED',
        source: 'ADMIN',
        failureCode: 'PROVIDER_NOT_FOUND',
        decidedBy: { userId, reasonCode: 'PROVIDER_NOT_FOUND' },
      });
      if (applied.outcome !== 'APPLIED') {
        throw conflict('CASE_SUBJECT_CHANGED', 'The refund changed. Look at the case again.');
      }
      return;
    }
    const ended = await this.online.endAttemptNotAtProvider(tx, current.subjectId, {
      source: 'ADMIN',
      reasonCode: 'PROVIDER_NOT_FOUND',
      requestId: actor.ctx.requestId ?? null,
      actorId: userId,
    });
    if (!ended) {
      throw conflict('CASE_SUBJECT_CHANGED', 'The payment changed. Look at the case again.');
    }
  }

  // ── guards ──────────────────────────────────────────────────────────────────

  private async load(id: string): Promise<CaseRow> {
    const row = await this.prisma.paymentReconciliationCase.findUnique({ where: { id } });
    if (!row) throw notFound();
    return row;
  }

  private async lockCase(tx: TransactionClient, id: string): Promise<CaseRow> {
    await tx.$queryRaw`SELECT id FROM payment_reconciliation_cases WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.paymentReconciliationCase.findUnique({ where: { id } });
    if (!row) throw notFound();
    return row;
  }

  private assertVersion(row: CaseRow, expected: number): void {
    if (row.version !== expected) {
      throw conflict('VERSION_CONFLICT', 'The case changed. Reload it and try again.');
    }
  }

  private assertCheckable(
    row: CaseRow,
    allowed: (kind: string) => boolean = isCheckableKind,
  ): void {
    if (row.status === 'RESOLVED') {
      throw conflict('CASE_RESOLVED', 'This case is already resolved.');
    }
    if (!allowed(row.kind)) {
      throw conflict(
        'CASE_NOT_CHECKABLE',
        'This kind of case has no provider outcome to check: it needs a person.',
      );
    }
  }

  private assertDecidable(row: CaseRow, actor: Actor): void {
    if (row.status !== 'RESOLUTION_PROPOSED') {
      throw conflict('CASE_NOT_PROPOSED', 'This case has no open proposal.');
    }
    if (row.proposedBy === actor.principal.userId) throw fourEyes();
  }

  /** Only an outcome the provider never named can be declared not found (§7.4). */
  private async assertNotFoundAllowed(row: CaseRow, escalated: boolean): Promise<void> {
    this.assertCheckable(row);
    const inapplicable = () =>
      conflict(
        'NOT_FOUND_NOT_APPLICABLE',
        'The provider has already named this object, or it is already settled.',
      );
    if (row.subjectType === 'REFUND') {
      const refund = await this.prisma.refund.findUnique({ where: { id: row.subjectId } });
      if (
        !refund ||
        refund.providerRefundRef ||
        (refund.status !== 'PROCESSING' && refund.status !== 'UNKNOWN')
      ) {
        throw inapplicable();
      }
    } else {
      const attempt = await this.prisma.paymentAttempt.findUnique({ where: { id: row.subjectId } });
      if (
        !attempt ||
        attempt.providerSessionRef ||
        attempt.providerPaymentRef ||
        !['CREATED', 'UNKNOWN', 'PENDING'].includes(attempt.status)
      ) {
        throw inapplicable();
      }
    }
    if (!row.paymentId) throw inapplicable();
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: row.paymentId } });
    const settings = await this.reconciliation.settingsFor(payment.marketId);
    const rows = await this.prisma.$queryRaw<{ age: number }[]>`
      SELECT EXTRACT(EPOCH FROM now() - first_seen_at)::float8 AS age
        FROM payment_reconciliation_cases WHERE id = ${row.id}::uuid`;
    const refusal = notFoundRefusal(
      { escalated, ageSeconds: rows[0]!.age, checks: checksOf(row.evidence) },
      settings,
    );
    if (refusal) throw conflict(refusal, REFUSALS[refusal]!);
  }

  private async freshCheck(id: string): Promise<CheckReport> {
    const claim = await this.reconciliation.claimById(id);
    if (!claim) {
      throw conflict('CASE_CHECK_IN_PROGRESS', 'This case is being checked. Try again shortly.');
    }
    return this.reconciliation.check(claim, 'ADMIN');
  }

  /** A fresh read right now: if the provider holds anything, it was applied and we refuse. */
  private async confirmStillNotFound(id: string): Promise<CheckReport> {
    const report = await this.freshCheck(id);
    if (report.result === 'CONFIRMED' || report.result === 'PENDING' || report.resolved) {
      throw conflict('PROVIDER_OBJECT_FOUND', 'The provider holds this object after all.');
    }
    if (report.result !== 'NOT_FOUND') {
      throw conflict(
        'PROVIDER_CHECK_INCONCLUSIVE',
        'The provider could not be asked just now. Try again later.',
      );
    }
    return report;
  }

  // ── history, audit, idempotency ─────────────────────────────────────────────

  private async record(
    tx: TransactionClient,
    row: CaseRow,
    to: CaseStatus,
    reasonCode: string,
    actor: Actor,
    extra: { note?: string },
  ): Promise<void> {
    if (row.paymentId) {
      await recordTransition(tx, {
        subjectType: 'CASE',
        subjectId: row.id,
        paymentId: row.paymentId,
        from: row.status,
        to,
        actor: { type: 'USER', id: actor.principal.userId },
        source: 'ADMIN',
        reasonCode,
        note: extra.note ?? null,
        requestId: actor.ctx.requestId ?? null,
      });
    }
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: `payments.case_${reasonCode.toLowerCase()}`,
        resourceType: 'payment_reconciliation_case',
        resourceId: row.id,
        requestId: actor.ctx.requestId ?? null,
        metadata: { kind: row.kind, subjectType: row.subjectType, subjectId: row.subjectId },
      },
      tx,
    );
  }

  /**
   * Idempotency-Key around a decision that needs a provider read first: the read (in \`prepare\`)
   * runs outside any transaction, and the writes it returns commit with the stored response.
   */
  private async once(
    actor: Actor,
    action: string,
    id: string,
    key: string,
    body: unknown,
    prepare: () => Promise<(tx: TransactionClient) => Promise<void>>,
  ): Promise<PaymentCaseDetail> {
    const begun = await this.idempotency.begin({
      scope: `user:${actor.principal.userId}`,
      operation: `POST /api/v1/admin/payment-cases/${id}/${action}`,
      key,
      requestHash: hashRequest(body),
    });
    // A replay answers with the case as it is now; nothing is done twice.
    if (begun.kind === 'replay') return this.detail(id);
    try {
      const write = await prepare();
      await this.prisma.$transaction(async (tx) => {
        await write(tx);
        await this.idempotency.complete(begun.recordId, begun.leaseToken, 200, { caseId: id }, tx);
      });
    } catch (error) {
      await this.idempotency.release(begun.recordId, begun.leaseToken);
      throw error;
    }
    return this.detail(id);
  }
}
