import { Module, type OnModuleInit } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { DeliveryQueriesModule } from '../delivery/delivery.public.js';
import { IdentityModule } from '../identity/identity.module.js';
import { StoreRatingModule, StoreRatingRegistry } from '../merchants/merchants.public.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import {
  OrderingQueriesModule,
  OrderReviewModule,
  OrderReviewRegistry,
} from '../ordering/ordering.public.js';
import { CustomerReviews } from './application/customer-reviews.service.js';
import { RatingAggregateStore } from './application/rating-aggregate-store.js';
import { ReviewListings } from './application/review-listings.service.js';
import { ReviewModeration } from './application/review-moderation.service.js';
import { StoreRatings } from './application/store-ratings.js';
import { AdminReviewsController } from './presentation/admin-reviews.controller.js';
import { MerchantReviewsController } from './presentation/merchant-reviews.controller.js';
import { PublicReviewsController } from './presentation/public-reviews.controller.js';
import { ReviewsController } from './presentation/reviews.controller.js';

/**
 * Reviews (T-REVIEW-001, ADR-0042). Owns: reviews, review_revisions, store_rating_aggregates.
 * It reads orders, deliveries and branches through their public contracts and changes nothing of
 * theirs. Public browse and the order view ask it through ports they define.
 */
@Module({
  imports: [
    ConfigurationCoreModule,
    IdentityModule,
    MerchantsModule,
    OrderingQueriesModule,
    DeliveryQueriesModule,
    StoreRatingModule,
    OrderReviewModule,
  ],
  controllers: [
    ReviewsController,
    PublicReviewsController,
    MerchantReviewsController,
    AdminReviewsController,
  ],
  providers: [
    CustomerReviews,
    RatingAggregateStore,
    ReviewListings,
    ReviewModeration,
    StoreRatings,
  ],
})
export class ReviewsModule implements OnModuleInit {
  constructor(
    private readonly storeRatings: StoreRatingRegistry,
    private readonly orderReviews: OrderReviewRegistry,
    private readonly ratings: StoreRatings,
    private readonly reviews: CustomerReviews,
  ) {}

  onModuleInit(): void {
    this.storeRatings.register(this.ratings);
    this.orderReviews.register(this.reviews);
  }
}
