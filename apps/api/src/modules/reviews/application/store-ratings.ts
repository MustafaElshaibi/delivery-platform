import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import type { StoreRatingPort } from '../../merchants/merchants.public.js';
import { type RatingSummary, ratingSummary } from '../domain/review-rules.js';

/** Reading branch ratings (T-REVIEW-001). Public browse gets them through the merchants port. */
@Injectable()
export class StoreRatings implements StoreRatingPort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
  ) {}

  /**
   * The public rating of branches of ONE market, in one query: absent where reviews are off or
   * a branch has fewer reviews than the market's minimum.
   */
  async publicRatings(
    storeIds: readonly string[],
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, RatingSummary>> {
    const result = new Map<string, RatingSummary>();
    if (storeIds.length === 0) return result;
    const policy = await this.policies.require('reviews.rules', { marketId }, db);
    if (!policy.enabled) return result;
    const rows = await db.storeRatingAggregate.findMany({
      where: { storeId: { in: [...storeIds] }, ratingCount: { gte: policy.minCountForAverage } },
    });
    for (const row of rows) {
      const summary = ratingSummary(row.ratingSum, row.ratingCount, policy.minCountForAverage);
      if (summary) result.set(row.storeId, summary);
    }
    return result;
  }

  /** For the branch's own members: every visible review counts, however few. */
  async memberRating(storeId: string): Promise<RatingSummary | null> {
    const row = await this.prisma.storeRatingAggregate.findUnique({ where: { storeId } });
    return row ? ratingSummary(row.ratingSum, row.ratingCount, 1) : null;
  }
}
