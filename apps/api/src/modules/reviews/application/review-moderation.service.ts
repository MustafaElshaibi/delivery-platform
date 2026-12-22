import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { moderationReason } from '../domain/review-rules.js';
import { RatingAggregateStore } from './rating-aggregate-store.js';
import { type AdminReview, ReviewListings } from './review-listings.service.js';

const reviewNotFound = () =>
  new DomainError('NOT_FOUND', 'REVIEW_NOT_FOUND', 'The review was not found.');

/**
 * Staff hide or restore a review, with a reason, audited. Nothing is rewritten or deleted: a
 * hidden review only leaves the branch's rating and the merchant and public lists.
 */
@Injectable()
export class ReviewModeration {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly aggregates: RatingAggregateStore,
    private readonly listings: ReviewListings,
  ) {}

  hide(staffId: string, reviewId: string, reason: string, requestId: string | null) {
    return this.moderate(staffId, reviewId, true, reason, requestId);
  }

  restore(staffId: string, reviewId: string, reason: string, requestId: string | null) {
    return this.moderate(staffId, reviewId, false, reason, requestId);
  }

  private async moderate(
    staffId: string,
    reviewId: string,
    hide: boolean,
    rawReason: string,
    requestId: string | null,
  ): Promise<AdminReview> {
    const reason = moderationReason(rawReason);
    const row = await this.prisma.$transaction(async (tx) => {
      // Edits and other moderators wait: the rating counted here cannot change underneath.
      await tx.$queryRaw`SELECT id FROM reviews WHERE id = ${reviewId}::uuid FOR UPDATE`;
      const review = await tx.review.findUnique({ where: { id: reviewId } });
      if (!review) throw reviewNotFound();
      if ((review.hiddenAt !== null) === hide) {
        throw new DomainError(
          'CONFLICT',
          hide ? 'REVIEW_ALREADY_HIDDEN' : 'REVIEW_NOT_HIDDEN',
          hide ? 'The review is already hidden.' : 'The review is not hidden.',
        );
      }
      const updated = await tx.review.update({
        where: { id: reviewId },
        data: hide
          ? { hiddenAt: new Date(), hiddenBy: staffId, hiddenReason: reason }
          : { hiddenAt: null, hiddenBy: null, hiddenReason: null },
      });
      if (hide) await this.aggregates.remove(tx, review.storeId, review.storeRating);
      else await this.aggregates.add(tx, review.storeId, review.storeRating);
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: staffId,
          action: hide ? 'review.hidden' : 'review.restored',
          resourceType: 'review',
          resourceId: reviewId,
          requestId,
          metadata: { reason, storeId: review.storeId, orderId: review.orderId },
        },
        tx,
      );
      return updated;
    });
    const [view] = await this.listings.adminRows([row]);
    return view!;
  }
}
