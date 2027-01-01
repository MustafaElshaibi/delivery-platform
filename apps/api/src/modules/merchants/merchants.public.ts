/**
 * Public contract of the merchants module (AGENTS.md §2): membership/branch-scope checks for
 * catalog, inventory and orders, and branch read models (open status, settings).
 */
import { Module } from '@nestjs/common';
import { MerchantQueries } from './application/merchant-queries.js';

/** The read-only queries alone: importing this never pulls in the merchant use cases. */
@Module({ providers: [MerchantQueries], exports: [MerchantQueries] })
export class MerchantQueriesModule {}

export {
  MembershipAccess,
  type MemberContext,
  type MemberPrincipal,
} from './application/membership-access.js';
export { StoreService, type StoreView } from './application/store.service.js';
export {
  MerchantQueries,
  type SellerNames,
  type StoreContext,
  type StoreSummary,
} from './application/merchant-queries.js';
export {
  DELIVERY_PROVIDERS,
  type DeliveryProvider,
  deliveryProviderOf,
} from './domain/delivery-provider.js';
export {
  type ListedStoreView,
  type FeedStoreView,
  PublicStores,
  type PublicStoreView,
  SEARCH_PAGE_MAX,
  storeNotVisible,
} from './application/public-stores.js';
export {
  type BranchRef,
  type StoreCourierPort,
  StoreCourierRegistry,
} from './application/store-courier-port.js';
export {
  StoreCoverageService,
  type StoreCoverageView,
} from './application/store-coverage.service.js';
export {
  type StoreRatingPort,
  type StoreRatingView,
  StoreRatingModule,
  StoreRatingRegistry,
} from './application/store-rating-port.js';
export {
  type ServedBranch,
  StoreDeliveryFeeModule,
  type StoreDeliveryFeePort,
  StoreDeliveryFeeRegistry,
} from './application/store-delivery-fee-port.js';
export { StoreTypeQueries, type StoreTypeFacts } from './application/store-types.queries.js';
export { distanceMeters } from './domain/store-coverage.js';
export { type ArrivalRange, arrivalRange } from './domain/arrival-range.js';
export { coarsePoint, HIDDEN_PICKUP_RADIUS_METERS } from './domain/store-types.js';
export {
  effectiveMinimumOrder,
  hasCapability,
  type MerchantCapability,
} from './domain/merchant-rules.js';
export {
  ArrivalRangeDto,
  InventoryModeDto,
  StoreDto,
  StoreRatingDto,
} from './presentation/merchant.dto.js';
export { PublicStoreDto, StorePointQueryDto } from './presentation/public-stores.controller.js';
export {
  type LaterFacts,
  LaterOrders,
  type LaterPolicy,
  type LaterSettingsInput,
  type LaterSettingsView,
  type LaterUnavailableReason,
} from './application/later-orders.service.js';
export {
  laterReminderAt,
  laterTiming,
  type LaterWindow,
  type WindowTimes,
  type WindowView,
  windowView,
} from './domain/later-windows.js';
export { DeliveryWindowDto } from './presentation/later-orders.dto.js';
