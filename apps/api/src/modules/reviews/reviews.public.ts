import { Module } from '@nestjs/common';
import { CourierRatings } from './application/courier-ratings.js';

/** Public contract of the reviews module for other modules (AGENTS.md §2): read-only queries. */
@Module({ providers: [CourierRatings], exports: [CourierRatings] })
export class ReviewQueriesModule {}
export { type CourierRating, CourierRatings } from './application/courier-ratings.js';
