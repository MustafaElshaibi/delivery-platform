import { Injectable, Module } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

export interface StoreRatingView {
  /** One decimal, e.g. `4.3` (computed by the server). */
  average: string;
  count: number;
}

/**
 * The public rating of branches (T-REVIEW-001). Ratings belong to the reviews module, which
 * implements this and registers it at startup, so the dependency points one way only
 * (reviews → merchants).
 */
export interface StoreRatingPort {
  /** Ratings of branches of one market; a branch without a showable rating is absent. */
  publicRatings(
    storeIds: readonly string[],
    marketId: string,
    db?: TransactionClient,
  ): Promise<Map<string, StoreRatingView>>;
}

@Injectable()
export class StoreRatingRegistry {
  private port: StoreRatingPort | undefined;

  register(port: StoreRatingPort): void {
    this.port = port;
  }

  get(): StoreRatingPort {
    if (!this.port) throw new Error('No StoreRatingPort registered (reviews module missing)');
    return this.port;
  }
}

@Module({ providers: [StoreRatingRegistry], exports: [StoreRatingRegistry] })
export class StoreRatingModule {}
