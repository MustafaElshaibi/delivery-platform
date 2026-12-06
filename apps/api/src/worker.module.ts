import { MerchantsWorkerModule } from './modules/merchants/merchants-worker.module.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module.js';
import { LoggingModule } from './platform/logging/logging.module.js';
import { WorkerMessagingModule } from './platform/messaging/worker-messaging.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { IdentityWorkerModule } from './modules/identity/identity-worker.module.js';
import { DeliveryWorkerModule } from './modules/delivery/delivery-worker.module.js';
import { OrderingWorkerModule } from './modules/ordering/ordering-worker.module.js';
import { NotificationsWorkerModule } from './modules/notifications/notifications.module.js';
import { RealtimeWorkerModule } from './modules/realtime/realtime-worker.module.js';
import { RetentionWorkerModule } from './modules/retention/retention-worker.module.js';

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
    MerchantsWorkerModule,
    OrderingWorkerModule,
    DeliveryWorkerModule,
    RealtimeWorkerModule,
    NotificationsWorkerModule,
    FilesWorkerModule,
    RetentionWorkerModule,
  ],
})
export class WorkerModule {}
