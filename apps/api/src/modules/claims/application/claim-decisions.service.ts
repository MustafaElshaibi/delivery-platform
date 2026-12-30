import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import {
  CAPPED_PAGE_SIZE,
  Paged,
  pageOfRows,
  unknownCursor,
} from '../../../platform/http/paging.js';
import { FileQueries } from '../../files/files.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { OrderClaimFacts } from '../../ordering/ordering.public.js';
import { CashRefundsService, type ClaimSplit } from '../../payments/payments.public.js';
import {
  type ClaimResult,
  type ClaimStatus,
  type CourierFinding,
  type DecisionAmounts,
  decisionAmounts,
  type DecisionRefusal,
} from '../domain/claims.js';
import {
  CLAIM_EVENTS,
  claimConflict,
  claimNotFound,
  claimStateConflict,
  ClaimRecords,
} from './claim-records.js';
import {
  answersSettled,
  CLAIM_INCLUDE,
  type ClaimRow,
  loadClaim,
  type StaffClaimView,
  staffView,
} from './claim-views.js';

type Actor = { principal: Principal; ctx: RequestContext };

const fourEyes = () =>
  new DomainError(
    'FORBIDDEN',
    'FOUR_EYES_REQUIRED',
    'A different person must decide what you proposed.',
  );

const REFUSALS: Record<DecisionRefusal, [string, string]> = {
  NOTHING_TO_REFUND: ['NOTHING_TO_REFUND', 'Nothing is left to give back on this order.'],
  GOODWILL_NOT_SET: ['GOODWILL_NOT_SET', 'No goodwill limit is set for this market.'],
  GOODWILL_OWN_COURIER: [
    'GOODWILL_NOT_ALLOWED',
    "No goodwill is given on an order delivered by the store's own courier.",
  ],
};

/** D-173 are development rules: no accountant has confirmed them. */
export function assertClaimRefundsEnabled(env: AppEnv): void {
  if (env.NODE_ENV === 'production' && !env.ITEM_CLAIM_REFUNDS_PRODUCTION_ENABLED) {
    throw new DomainError(
      'RULE_VIOLATION',
      'CLAIM_REFUNDS_DISABLED',
      'Refunds from claims are not enabled in this environment.',
    );
  }
}

/**
 * Deciding a claim (T-PAYMENT-009, D-173i): one person proposes a result with the amounts the
 * server computed, a different person approves it. The approval creates the cash refund and its
 * entry in the same transaction; paying it back is the ordinary two-person disbursement. A courier
 * is never charged: their review is a separate two-person finding.
 */
@Injectable()
export class ClaimDecisionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly records: ClaimRecords,
    private readonly idempotency: IdempotencyService,
    private readonly orders: OrderClaimFacts,
    private readonly cashRefunds: CashRefundsService,
    private readonly files: FileQueries,
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async list(filter: {
    marketId?: string;
    status?: ClaimStatus;
    orderId?: string;
    cursor?: string;
    limit?: number;
  }): Promise<Paged<StaffClaimView>> {
    const { marketId, status, orderId, cursor, limit = CAPPED_PAGE_SIZE } = filter;
    const after = cursor
      ? await this.prisma.itemClaim.findUnique({
          where: { id: cursor },
          select: { id: true, createdAt: true },
        })
      : null;
    if (cursor && !after) throw unknownCursor();
    const rows = await this.prisma.itemClaim.findMany({
      where: {
        ...(marketId ? { marketId } : {}),
        ...(status ? { status } : {}),
        ...(orderId ? { orderId } : {}),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      include: CLAIM_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const views = await this.views(this.prisma, rows);
    return pageOfRows(rows, limit, (c) => views.get(c.id)!);
  }

  async get(claimId: string): Promise<StaffClaimView> {
    return this.view(this.prisma, claimId);
  }

  /** A private photo: issuing the link is audited. */
  async photo(claimId: string, actor: Actor) {
    const claim = await this.prisma.itemClaim.findUnique({ where: { id: claimId } });
    if (!claim) throw claimNotFound();
    const link = await this.files.privateDownload('ITEM_CLAIM_PHOTO', claim.photoFileId);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.principal.userId,
      action: 'claims.photo_viewed',
      resourceType: 'item_claim',
      resourceId: claim.id,
      requestId: actor.ctx.requestId ?? null,
      metadata: { orderId: claim.orderId },
    });
    return link;
  }

  async propose(
    claimId: string,
    input: { result: ClaimResult; goodwill?: boolean; note: string },
    key: string,
    actor: Actor,
  ) {
    return this.once(actor, 'claim.propose', key, { claimId, ...input }, 201, async (tx) => {
      let claim = await this.records.lock(tx, claimId);
      const now = await this.records.now(tx);
      // An offer the customer never answered lapses with the time to answer.
      if (claim.status === 'REPLACEMENT_OFFERED' && now >= claim.answersDueAt) {
        await tx.itemClaimReplacement.update({
          where: { claimId },
          data: { outcome: 'WITHDRAWN', outcomeSource: 'SYSTEM', outcomeAt: now },
        });
        await this.records.move(tx, claim, 'OPEN');
        claim = await this.records.reload(tx, claimId);
      }
      if (claim.status === 'REPLACEMENT_OFFERED' || claim.status === 'REPLACEMENT_ACCEPTED') {
        throw claimConflict(
          'REPLACEMENT_PENDING',
          'A replacement is waiting. Record what happened to it first.',
        );
      }
      if (claim.status !== 'OPEN') throw claimStateConflict();
      if (!answersSettled(claim, now)) {
        throw claimConflict(
          'CLAIM_AWAITING_ANSWERS',
          'The store and the courier still have time to answer.',
        );
      }
      const goodwill = input.result === 'CAUSE_UNKNOWN' && input.goodwill === true;
      const amounts = await this.amounts(tx, claim, input.result, goodwill);
      const proposal = await tx.itemClaimProposal.create({
        data: {
          claimId,
          result: input.result,
          ...amounts,
          note: input.note.trim(),
          proposedBy: actor.principal.userId,
        },
      });
      await this.records.move(tx, claim, 'PROPOSED');
      await this.record(tx, actor, 'claims.proposed', claim.id, {
        proposalId: proposal.id,
        result: input.result,
        amountMinor: amounts.amountMinor.toString(),
      });
      return this.view(tx, claimId);
    });
  }

  async approve(proposalId: string, note: string | null, key: string, actor: Actor) {
    return this.once(actor, 'claim.approve', key, { proposalId, note }, 200, async (tx) => {
      const { proposal, claim } = await this.lockProposal(tx, proposalId);
      if (proposal.proposedBy === actor.principal.userId) throw fourEyes();
      const result = proposal.result as ClaimResult;
      const amounts = await this.amounts(
        tx,
        claim,
        result,
        result === 'CAUSE_UNKNOWN' && proposal.amountMinor > 0n,
      );
      // What the second person approves is exactly what the books will get.
      if (
        amounts.amountMinor !== proposal.amountMinor ||
        amounts.merchantDebitMinor !== proposal.merchantDebitMinor ||
        amounts.commissionMinor !== proposal.commissionMinor ||
        amounts.expenseMinor !== proposal.expenseMinor
      ) {
        throw claimConflict(
          'CLAIM_AMOUNT_CHANGED',
          'The amount this claim would give back changed. Withdraw or reject and propose again.',
        );
      }
      if (amounts.amountMinor > 0n) assertClaimRefundsEnabled(this.env);
      await tx.itemClaimProposal.update({
        where: { id: proposalId },
        data: {
          status: 'APPROVED',
          decidedBy: actor.principal.userId,
          decidedAt: await this.records.now(tx),
          decisionNote: note?.trim() || null,
        },
      });
      let refundId: string | null = null;
      if (amounts.amountMinor > 0n) {
        const chain = await this.cashRefunds.lockCashChain(tx, claim.orderId);
        const split: ClaimSplit =
          result === 'STORE_AT_FAULT'
            ? {
                bearer: 'STORE',
                merchantDebitMinor: amounts.merchantDebitMinor,
                commissionMinor: amounts.commissionMinor,
              }
            : { bearer: 'PLATFORM', expenseMinor: amounts.expenseMinor };
        refundId = await this.cashRefunds.createClaimRefund(tx, chain, {
          claimId: claim.id,
          amountMinor: amounts.amountMinor,
          split,
          note: proposal.note,
          proposerId: proposal.proposedBy,
          approverId: actor.principal.userId,
          requestId: actor.ctx.requestId ?? null,
        });
      }
      await tx.itemClaim.update({
        where: { id: claim.id },
        data: { status: 'DECIDED', refundId, version: { increment: 1 }, updatedAt: new Date() },
      });
      await this.record(tx, actor, 'claims.approved', claim.id, {
        proposalId,
        result,
        amountMinor: amounts.amountMinor.toString(),
        refundId,
      });
      await this.records.announce(tx, CLAIM_EVENTS.decided, claim, {
        result,
        amountMinor: amounts.amountMinor.toString(),
        currency: claim.currency,
      });
      return this.view(tx, claim.id);
    });
  }

  async reject(proposalId: string, note: string, key: string, actor: Actor) {
    return this.close(proposalId, 'REJECTED', note, key, actor);
  }

  async withdraw(proposalId: string, key: string, actor: Actor) {
    return this.close(proposalId, 'WITHDRAWN', null, key, actor);
  }

  private async close(
    proposalId: string,
    status: 'REJECTED' | 'WITHDRAWN',
    note: string | null,
    key: string,
    actor: Actor,
  ) {
    const operation = `claim.${status.toLowerCase()}`;
    return this.once(actor, operation, key, { proposalId, note }, 200, async (tx) => {
      const { proposal, claim } = await this.lockProposal(tx, proposalId);
      const own = proposal.proposedBy === actor.principal.userId;
      if (status === 'REJECTED' && own) throw fourEyes();
      if (status === 'WITHDRAWN' && !own) {
        throw new DomainError(
          'FORBIDDEN',
          'NOT_YOUR_PROPOSAL',
          'Only the person who proposed it can withdraw it.',
        );
      }
      await tx.itemClaimProposal.update({
        where: { id: proposalId },
        data: {
          status,
          decidedBy: actor.principal.userId,
          decidedAt: await this.records.now(tx),
          decisionNote: note?.trim() || null,
        },
      });
      await this.records.move(tx, claim, 'OPEN');
      await this.record(tx, actor, `claims.${status.toLowerCase()}`, claim.id, { proposalId });
      return this.view(tx, claim.id);
    });
  }

  /** Staff record what happened to an accepted replacement, when the customer did not. */
  async replacementOutcome(
    claimId: string,
    input: { delivered: boolean; note: string },
    actor: Actor,
  ): Promise<StaffClaimView> {
    return this.prisma.$transaction(async (tx) => {
      const claim = await this.records.lock(tx, claimId);
      if (claim.status !== 'REPLACEMENT_ACCEPTED') throw claimStateConflict();
      const outcome = input.delivered ? 'DELIVERED' : 'NOT_DELIVERED';
      await tx.itemClaimReplacement.update({
        where: { claimId },
        data: {
          outcome,
          outcomeSource: 'STAFF',
          outcomeBy: actor.principal.userId,
          outcomeNote: input.note.trim(),
          outcomeAt: await this.records.now(tx),
        },
      });
      await this.records.move(tx, claim, input.delivered ? 'REPLACED' : 'OPEN');
      await this.record(tx, actor, 'claims.replacement_recorded', claimId, { outcome });
      return this.view(tx, claimId);
    });
  }

  async proposeCourierReview(
    claimId: string,
    input: { finding: CourierFinding; note: string },
    actor: Actor,
  ): Promise<StaffClaimView> {
    return this.prisma.$transaction(async (tx) => {
      const claim = await this.records.lock(tx, claimId);
      const decided = claim.proposals.find((p) => p.status === 'APPROVED');
      if (decided?.result !== 'PLATFORM_AT_FAULT' || claim.courierId === null || claim.ownCourier) {
        throw claimConflict(
          'COURIER_REVIEW_NOT_APPLICABLE',
          'A courier is reviewed only after a claim was decided against the platform or its courier.',
        );
      }
      if (claim.courierReviews.some((r) => r.status !== 'REJECTED')) {
        throw claimConflict('COURIER_REVIEW_EXISTS', 'This claim already has a courier review.');
      }
      const review = await tx.itemClaimCourierReview.create({
        data: {
          claimId,
          finding: input.finding,
          note: input.note.trim(),
          proposedBy: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'claims.courier_review_proposed', claimId, {
        reviewId: review.id,
        finding: input.finding,
      });
      return this.view(tx, claimId);
    });
  }

  async decideCourierReview(
    reviewId: string,
    status: 'CONFIRMED' | 'REJECTED',
    note: string | null,
    actor: Actor,
  ): Promise<StaffClaimView> {
    return this.prisma.$transaction(async (tx) => {
      const first = await tx.itemClaimCourierReview.findUnique({ where: { id: reviewId } });
      if (!first) throw claimNotFound();
      await this.records.lock(tx, first.claimId);
      const review = await tx.itemClaimCourierReview.findUniqueOrThrow({
        where: { id: reviewId },
      });
      if (review.status !== 'PROPOSED') throw claimStateConflict();
      if (review.proposedBy === actor.principal.userId) throw fourEyes();
      await tx.itemClaimCourierReview.update({
        where: { id: reviewId },
        data: {
          status,
          decidedBy: actor.principal.userId,
          decidedAt: await this.records.now(tx),
          decisionNote: note?.trim() || null,
        },
      });
      await this.record(
        tx,
        actor,
        `claims.courier_review_${status.toLowerCase()}`,
        review.claimId,
        {
          reviewId,
        },
      );
      return this.view(tx, review.claimId);
    });
  }

  // ── shared ────────────────────────────────────────────────────────────────

  private async amounts(
    tx: TransactionClient,
    claim: ClaimRow,
    result: ClaimResult,
    goodwill: boolean,
  ): Promise<DecisionAmounts> {
    const limit = goodwill
      ? (await this.records.policy(claim.marketId, tx))?.goodwillLimit
      : undefined;
    const payment = await this.cashRefunds.claimPayment(claim.orderId, tx);
    const amounts = decisionAmounts({
      result,
      goodwill,
      goodwillLimitMinor:
        limit && limit.currency === claim.currency ? BigInt(limit.amountMinor) : null,
      ownCourier: claim.ownCourier,
      itemsMinor: claim.lines.reduce((n, l) => n + l.amountMinor, 0n),
      itemsCommissionMinor: claim.lines.reduce((n, l) => n + l.commissionMinor, 0n),
      deliveryFeeMinor: claim.deliveryFeeMinor,
      roomMinor: payment?.roomMinor ?? 0n,
    });
    if (typeof amounts === 'string') throw claimConflict(...REFUSALS[amounts]);
    return amounts;
  }

  private async lockProposal(tx: TransactionClient, proposalId: string) {
    const first = await tx.itemClaimProposal.findUnique({ where: { id: proposalId } });
    if (!first) throw claimNotFound();
    const claim = await this.records.lock(tx, first.claimId);
    const proposal = claim.proposals.find((p) => p.id === proposalId)!;
    if (proposal.status !== 'PROPOSED') {
      throw claimConflict('CLAIM_PROPOSAL_DECIDED', 'This proposal was already decided.');
    }
    return { proposal, claim };
  }

  private async once(
    actor: Actor,
    operation: string,
    key: string,
    body: unknown,
    status: number,
    work: (tx: TransactionClient) => Promise<StaffClaimView>,
  ) {
    return this.idempotency.execute<StaffClaimView>(
      { scope: `user:${actor.principal.userId}`, operation, key, requestHash: hashRequest(body) },
      async (tx) => ({ status, body: await work(tx) }),
    );
  }

  private async record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    claimId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType: 'item_claim',
        resourceId: claimId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }

  private async views(
    db: TransactionClient,
    rows: ClaimRow[],
  ): Promise<Map<string, StaffClaimView>> {
    const orders = await this.orders.many(
      rows.map((r) => r.orderId),
      db,
    );
    const states = await this.cashRefunds.claimRefundStates(
      rows.flatMap((c) => (c.refundId ? [c.refundId] : [])),
      db,
    );
    const now = await this.records.now(db);
    return new Map(
      rows.map((c) => [
        c.id,
        staffView(
          c,
          orders.get(c.orderId)!,
          c.refundId ? (states.get(c.refundId) ?? null) : null,
          now,
        ),
      ]),
    );
  }

  private async view(db: TransactionClient, claimId: string): Promise<StaffClaimView> {
    const claim = await loadClaim(db, claimId);
    if (!claim) throw claimNotFound();
    return (await this.views(db, [claim])).get(claimId)!;
  }
}
