import { Module } from '@nestjs/common';
import { MarketSales } from './application/market-sales.js';
import { OrderClaimFacts } from './application/order-claim-facts.js';
import { OrderFigures } from './application/order-figures.js';
import { OrderParties } from './application/order-parties.js';
import { SalesQueries } from './application/sales-queries.js';

/**
 * Public contract of the ordering module for other modules (AGENTS.md §2): read-only queries.
 * Importing this module never pulls in the ordering use cases.
 */
@Module({
  providers: [OrderParties, OrderFigures, SalesQueries, MarketSales, OrderClaimFacts],
  exports: [OrderParties, OrderFigures, MarketSales, OrderClaimFacts],
})
export class OrderingQueriesModule {}

export {
  type MarketOrderFigures,
  type OrderDay,
  OrderFigures,
} from './application/order-figures.js';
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
export {
  type ClaimableOrderLine,
  type ClaimOrderFacts,
  OrderClaimFacts,
} from './application/order-claim-facts.js';
