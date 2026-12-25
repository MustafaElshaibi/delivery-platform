import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { DeliveryCoreModule } from '../delivery/delivery.public.js';
import { IdentityQueriesModule } from '../identity/identity-queries.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PromotionsCoreModule } from '../promotions/promotions.public.js';
import { OrderFulfilmentAdapter } from './application/order-fulfilment.adapter.js';
import { OrderPaymentAdapter } from './application/order-payment.adapter.js';
import { OrderLifecycle } from './application/order-lifecycle.js';
import { OrderReminders } from './application/order-reminders.js';
import { OrderRevisions } from './application/order-revisions.js';
import {
  OrderDeadlineConsumer,
  OrderDeadlineScheduler,
  OrderDeadlineSweeper,
} from './infrastructure/order-deadlines.js';

/** Worker-side ordering: reminder and acceptance-deadline jobs and the recovery sweep (D-006). */
@Module({
  imports: [
    WorkerMessagingModule,
    InventoryModule,
    PaymentsModule,
    PromotionsCoreModule,
    DeliveryCoreModule,
    MerchantsModule,
    // OrderFulfilmentAdapter.customerRisk (delivery PIN risk rules, D-025).
    ConfigurationCoreModule,
    IdentityQueriesModule,
  ],
  providers: [
    OrderLifecycle,
    OrderRevisions,
    OrderReminders,
    OrderFulfilmentAdapter,
    OrderPaymentAdapter,
    OrderDeadlineScheduler,
    OrderDeadlineConsumer,
    OrderDeadlineSweeper,
  ],
})
export class OrderingWorkerModule {}
