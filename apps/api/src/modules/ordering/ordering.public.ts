import { Module } from '@nestjs/common';
import { MarketSales } from './application/market-sales.js';
import { OrderParties } from './application/order-parties.js';
import { SalesQueries } from './application/sales-queries.js';

/**
 * Public contract of the ordering module for other modules (AGENTS.md §2): read-only queries.
 * Importing this module never pulls in the ordering use cases.
 */
@Module({
  providers: [OrderParties, SalesQueries, MarketSales],
  exports: [OrderParties, MarketSales],
})
export class OrderingQueriesModule {}

export {
  type Numbered,
  OrderParties,
  type OrderCompletionView,
  type OrderPartiesView,
  type OrderReferenceView,
} from './application/order-parties.js';
export {
  type OrderReviewPort,
  type OrderReviewSummary,
  OrderReviewModule,
  OrderReviewRegistry,
} from './application/order-review-port.js';
export { type ClosedStatus, type SalesScope } from './application/sales-queries.js';
export { type DurationFigures, MarketSales } from './application/market-sales.js';
export {
  SalesCurrencyDto,
  SalesDayDto,
  SalesHourDto,
  SalesProductDto,
  SalesTotalsDto,
} from './presentation/sales.dto.js';
