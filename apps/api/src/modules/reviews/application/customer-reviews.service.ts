import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { CourierAssignmentQueries } from '../../delivery/delivery.public.js';
import {
  OrderParties,
  type OrderReviewPort,
  type OrderReviewSummary,
} from '../../ordering/ordering.public.js';
import {
  blocked,
  cleanComment,
  creationBlock,
  editBlock,
  type ReviewBlock,
  reviewDeadline,
} from '../domain/review-rules.js';
import { RatingAggregateStore } from './rating-aggregate-store.js';
import { REVIEW_SUBMITTED } from './review-events.js';

export interface ReviewInput {
  storeRating: number;
  courierRating?: number | null | undefined;
  comment?: string | null | undefined;
}

/** The customer's own review of one order, and what they may still do. */
export interface OwnReviewState {
  orderId: string;
  canReview: boolean;
  canEdit: boolean;
  /** A courier handed the goods over, so the courier can be rated. */
  canRateCourier: boolean;
  /** Why it cannot be created or edited now; null when it can. */
  reason: ReviewBlock | null;
  /** Until when a first review is accepted; null unless the order is completed. */
  reviewUntil: string | null;
  review: {
    storeRating: number;
    courierRating: number | null;
    comment: string | null;
    createdAt: string;
    updatedAt: string;
    editableUntil: string;
    /** Staff hid it: it is out of the branch's rating. */
    hidden: boolean;
  } | null;
}

const orderNotFound = () =>
  new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');

/**
 * One review per completed, delivered order, written by its customer (T-REVIEW-001, ADR-0042).
 * It changes no order, payment, pay, ranking or dispatch.
 */
@Injectable()
export class CustomerReviews implements OrderReviewPort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxWriter,
    private readonly policies: PolicyResolver,
    private readonly orders: OrderParties,
    private readonly couriers: CourierAssignmentQueries,
    private readonly aggregates: RatingAggregateStore,
  ) {}

  state(customerId: string, orderId: string): Promise<OwnReviewState> {
    return this.read(this.prisma, customerId, orderId);
  }

  /** What the order view shows. */
  async summary(orderId: string, customerId: string): Promise<OrderReviewSummary> {
    const state = await this.read(this.prisma, customerId, orderId);
    return { canReview: state.canReview, reviewed: state.review !== null };
  }

  /** Creates the review, or edits it inside the edit window (the previous version is kept). */
  async put(
    customerId: string,
    orderId: string,
    input: ReviewInput,
    idempotencyKey: string,
  ): Promise<OwnReviewState> {
    const storeRating = input.storeRating;
    const courierRating = input.courierRating ?? null;
    const comment = cleanComment(input.comment);
    const result = await this.idempotency.execute<OwnReviewState>(
      {
        scope: `user:${customerId}`,
        operation: `PUT /api/v1/orders/${orderId}/review`,
        key: idempotencyKey,
        requestHash: hashRequest(input),
      },
      async (tx) => {
        // Parallel writes about one order queue here: the second sees the first one's review.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`review:${orderId}`}))`;
        const facts = await this.facts(tx, customerId, orderId);
        // Moderation locks the same row.
        await tx.$queryRaw`SELECT id FROM reviews WHERE order_id = ${orderId}::uuid FOR UPDATE`;
        const current = await tx.review.findUnique({ where: { orderId } });
        const policy = await this.policies.require(
          'reviews.rules',
          { marketId: facts.marketId },
          tx,
        );
        const now = await this.now(tx);

        const handover = current ? null : await this.couriers.handover(orderId, tx);
        const courierId = current ? current.courierId : (handover?.courierId ?? null);
        const reason = current
          ? editBlock({
              enabled: policy.enabled,
              hidden: current.hiddenAt !== null,
              editableUntil: current.editableUntil,
              now,
            })
          : creationBlock({
              enabled: policy.enabled,
              windowDays: policy.windowDays,
              orderStatus: facts.status,
              completedAt: facts.closedAt,
              delivered: handover !== null,
              now,
            });
        if (reason) throw blocked(reason);
        if (courierRating !== null && courierId === null) {
          throw new DomainError(
            'RULE_VIOLATION',
            'REVIEW_NO_COURIER',
            'No courier delivered this order, so there is no courier to rate.',
            [{ field: 'courierRating', issue: 'must be empty' }],
          );
        }

        if (!current) {
          const review = await tx.review.create({
            data: {
              orderId,
              customerId,
              storeId: facts.storeId,
              marketId: facts.marketId,
              courierId,
              storeRating,
              courierRating,
              comment,
              createdAt: now,
              updatedAt: now,
              editableUntil: new Date(now.getTime() + policy.editWindowHours * 3_600_000),
            },
          });
          await this.aggregates.add(tx, facts.storeId, storeRating);
          await this.outbox.append(tx, {
            eventType: REVIEW_SUBMITTED,
            aggregateType: 'review',
            aggregateId: review.id,
            payload: { reviewId: review.id, orderId, storeId: facts.storeId },
          });
        } else if (
          current.storeRating !== storeRating ||
          current.courierRating !== courierRating ||
          current.comment !== comment
        ) {
          // The history first: the database refuses an edit whose previous version is not kept.
          await tx.reviewRevision.create({
            data: {
              reviewId: current.id,
              revision: current.revision,
              storeRating: current.storeRating,
              courierRating: current.courierRating,
              comment: current.comment,
              writtenAt: current.updatedAt,
              replacedAt: now,
            },
          });
          await tx.review.update({
            where: { id: current.id },
            data: {
              storeRating,
              courierRating,
              comment,
              revision: { increment: 1 },
              updatedAt: now,
            },
          });
          await this.aggregates.change(tx, current.storeId, current.storeRating, storeRating);
        }
        return { status: 200, body: await this.read(tx, customerId, orderId) };
      },
    );
    return result.body;
  }

  private async facts(db: TransactionClient, customerId: string, orderId: string) {
    const facts = await this.orders.completion(orderId, db);
    // Another customer's order looks like no order.
    if (!facts || facts.customerId !== customerId) throw orderNotFound();
    return facts;
  }

  private async now(db: TransactionClient): Promise<Date> {
    const rows = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return rows[0]!.now;
  }

  private async read(
    db: TransactionClient,
    customerId: string,
    orderId: string,
  ): Promise<OwnReviewState> {
    const facts = await this.facts(db, customerId, orderId);
    const review = await db.review.findUnique({ where: { orderId } });
    const policy = await this.policies.require('reviews.rules', { marketId: facts.marketId }, db);
    const now = await this.now(db);
    const reviewUntil =
      facts.status === 'COMPLETED' && facts.closedAt
        ? reviewDeadline(facts.closedAt, policy.windowDays).toISOString()
        : null;
    if (review) {
      const reason = editBlock({
        enabled: policy.enabled,
        hidden: review.hiddenAt !== null,
        editableUntil: review.editableUntil,
        now,
      });
      return {
        orderId,
        canReview: false,
        canEdit: reason === null,
        canRateCourier: review.courierId !== null,
        reason,
        reviewUntil,
        review: {
          storeRating: review.storeRating,
          courierRating: review.courierRating,
          comment: review.comment,
          createdAt: review.createdAt.toISOString(),
          updatedAt: review.updatedAt.toISOString(),
          editableUntil: review.editableUntil.toISOString(),
          hidden: review.hiddenAt !== null,
        },
      };
    }
    const handover =
      facts.status === 'COMPLETED' ? await this.couriers.handover(orderId, db) : null;
    const reason = creationBlock({
      enabled: policy.enabled,
      windowDays: policy.windowDays,
      orderStatus: facts.status,
      completedAt: facts.closedAt,
      delivered: handover !== null,
      now,
    });
    return {
      orderId,
      canReview: reason === null,
      canEdit: false,
      canRateCourier: !!handover?.courierId,
      reason,
      reviewUntil,
      review: null,
    };
  }
}
