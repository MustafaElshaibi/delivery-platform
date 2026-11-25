import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { OrderLifecycle } from './application/order-lifecycle.js';
import {
  OrderDeadlineConsumer,
  OrderDeadlineScheduler,
  OrderDeadlineSweeper,
} from './infrastructure/order-deadlines.js';

/** Worker-side ordering: acceptance-deadline jobs and the recovery sweep (D-006). */
@Module({
  imports: [WorkerMessagingModule, InventoryModule, PaymentsModule],
  providers: [OrderLifecycle, OrderDeadlineScheduler, OrderDeadlineConsumer, OrderDeadlineSweeper],
})
export class OrderingWorkerModule {}
