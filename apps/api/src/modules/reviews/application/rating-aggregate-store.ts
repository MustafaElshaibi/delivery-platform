import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

/**
 * store_rating_aggregates: the sum and count of each branch's visible store ratings, changed in
 * the same transaction as the review. Writers change the review row first, then this one, and the
 * increments are atomic, so parallel reviews, edits, hides and restores cannot lose an update.
 */
@Injectable()
export class RatingAggregateStore {
  constructor(private readonly prisma: PrismaService) {}

  /** A newly visible rating (a new or restored review). */
  async add(tx: TransactionClient, storeId: string, rating: number): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO store_rating_aggregates (store_id, rating_sum, rating_count, updated_at)
      VALUES (${storeId}::uuid, ${rating}, 1, now())
      ON CONFLICT (store_id) DO UPDATE SET
        rating_sum = store_rating_aggregates.rating_sum + ${rating},
        rating_count = store_rating_aggregates.rating_count + 1,
        updated_at = now()`;
  }

  /** A rating that stops being visible (hidden by staff). */
  async remove(tx: TransactionClient, storeId: string, rating: number): Promise<void> {
    await tx.$executeRaw`
      UPDATE store_rating_aggregates SET
        rating_sum = rating_sum - ${rating}, rating_count = rating_count - 1, updated_at = now()
      WHERE store_id = ${storeId}::uuid`;
  }

  /** A visible rating edited from one value to another. */
  async change(tx: TransactionClient, storeId: string, from: number, to: number): Promise<void> {
    if (from === to) return;
    await tx.$executeRaw`
      UPDATE store_rating_aggregates SET
        rating_sum = rating_sum + ${to - from}, updated_at = now()
      WHERE store_id = ${storeId}::uuid`;
  }

  /**
   * Recomputes every aggregate from the reviews. Review writes wait while it runs; readers see
   * the old values until it commits. Returns the number of branches with a visible rating.
   */
  async rebuild(): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE reviews IN SHARE MODE`;
        await tx.$executeRaw`DELETE FROM store_rating_aggregates`;
        return tx.$executeRaw`
          INSERT INTO store_rating_aggregates (store_id, rating_sum, rating_count, updated_at)
          SELECT store_id, SUM(store_rating), COUNT(*)::int, now()
          FROM reviews WHERE hidden_at IS NULL GROUP BY store_id`;
      },
      { maxWait: 10_000, timeout: 120_000 },
    );
  }
}
