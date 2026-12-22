import { Module } from '@nestjs/common';
import { OrderParties } from './application/order-parties.js';

/**
 * Public contract of the ordering module for other modules (AGENTS.md §2): read-only queries.
 * Importing this module never pulls in the ordering use cases.
 */
@Module({ providers: [OrderParties], exports: [OrderParties] })
export class OrderingQueriesModule {}

export {
  OrderParties,
  type OrderPartiesView,
  type OrderReferenceView,
} from './application/order-parties.js';
