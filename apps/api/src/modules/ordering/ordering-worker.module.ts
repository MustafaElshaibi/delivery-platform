import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { DeliveryCoreModule } from '../delivery/delivery.public.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { OrderFulfilmentAdapter } from './application/order-fulfilment.adapter.js';
import { OrderLifecycle } from './application/order-lifecycle.js';
import {
  OrderDeadlineConsumer,
  OrderDeadlineScheduler,
  OrderDeadlineSweeper,
} from './infrastructure/order-deadlines.js';

/** Worker-side ordering: acceptance-deadline jobs and the recovery sweep (D-006). */
@Module({
  imports: [
    WorkerMessagingModule,
    InventoryModule,
    PaymentsModule,
    DeliveryCoreModule,
    MerchantsModule,
  ],
  providers: [
    OrderLifecycle,
    OrderFulfilmentAdapter,
    OrderDeadlineScheduler,
    OrderDeadlineConsumer,
    OrderDeadlineSweeper,
  ],
})
export class OrderingWorkerModule {}
