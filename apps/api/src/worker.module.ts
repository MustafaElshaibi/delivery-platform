import { MerchantsWorkerModule } from './modules/merchants/merchants-worker.module.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module.js';
import { LoggingModule } from './platform/logging/logging.module.js';
import { INTEGRATION_EVENTS_QUEUE } from './platform/messaging/outbox.types.js';
import { METRIC_QUEUE_NAMES, WorkerMetrics } from './platform/observability/worker-metrics.js';
import { PUSH_QUEUE } from './modules/notifications/infrastructure/push-queue.js';
import { DISPATCH_QUEUE } from './modules/delivery/infrastructure/dispatch-jobs.js';
import { ORDER_DEADLINES_QUEUE } from './modules/ordering/infrastructure/order-deadlines.js';
import { RETENTION_QUEUE } from './modules/retention/infrastructure/retention-job.js';
import { CustomersWorkerModule } from './modules/customers/customers-worker.module.js';
import { WorkerMessagingModule } from './platform/messaging/worker-messaging.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { IdentityWorkerModule } from './modules/identity/identity-worker.module.js';
import { DeliveryWorkerModule } from './modules/delivery/delivery-worker.module.js';
import { PAYMENT_DEADLINES_QUEUE } from './modules/payments/infrastructure/payment-deadlines.js';
import { PaymentsWorkerModule } from './modules/payments/payments-worker.module.js';
import { OrderingWorkerModule } from './modules/ordering/ordering-worker.module.js';
import { NotificationsWorkerModule } from './modules/notifications/notifications.module.js';
import { RealtimeWorkerModule } from './modules/realtime/realtime-worker.module.js';
import { RetentionWorkerModule } from './modules/retention/retention-worker.module.js';
import { LedgerWorkerModule } from './modules/ledger/ledger-worker.module.js';
import { OutgoingMoneyWorkerModule } from './modules/outgoing-money/outgoing-money-worker.module.js';
import { SettlementWorkerModule } from './modules/settlement/settlement-worker.module.js';
import { SupportWorkerModule } from './modules/support/support-worker.module.js';

/**
 * Root module of the background worker process: outbox relay, BullMQ consumers, scheduled jobs.
 * Exposes no public HTTP interface (plan §7 "API and Worker organisation").
 */
import { FilesWorkerModule } from './modules/files/files-worker.module.js';
@Module({
  imports: [
    ConfigModule,
    LoggingModule.forService('worker'),
    PlatformModule,
    WorkerMessagingModule,
    IdentityWorkerModule,
    CustomersWorkerModule,
    MerchantsWorkerModule,
    OrderingWorkerModule,
    PaymentsWorkerModule,
    DeliveryWorkerModule,
    RealtimeWorkerModule,
    NotificationsWorkerModule,
    FilesWorkerModule,
    RetentionWorkerModule,
    SettlementWorkerModule,
    OutgoingMoneyWorkerModule,
    LedgerWorkerModule,
    SupportWorkerModule,
  ],
  providers: [
    {
      provide: METRIC_QUEUE_NAMES,
      useValue: [
        INTEGRATION_EVENTS_QUEUE,
        PUSH_QUEUE,
        DISPATCH_QUEUE,
        ORDER_DEADLINES_QUEUE,
        PAYMENT_DEADLINES_QUEUE,
        RETENTION_QUEUE,
      ],
    },
    WorkerMetrics,
  ],
})
export class WorkerModule {}
