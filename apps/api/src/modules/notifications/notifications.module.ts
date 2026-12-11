import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { NotificationRecorder } from './application/notification-recorder.js';
import { NotificationService } from './application/notification.service.js';
import { TemplateAdminService } from './application/template-admin.service.js';
import { TemplatesCoreModule } from './notifications.public.js';
import { MarketQueries } from '../geo/geo.public.js';
import { AdminNotificationTemplatesController } from './presentation/admin-notification-templates.controller.js';
import { NotificationsController } from './presentation/notifications.controller.js';

/**
 * Notifications (T-NOTIFY-001, ADR-0015). Owns: notifications.
 * API side: the signed-in account's in-app notifications. Records are written by the worker.
 */
@Module({
  imports: [TemplatesCoreModule],
  controllers: [NotificationsController, AdminNotificationTemplatesController],
  providers: [NotificationService, TemplateAdminService, MarketQueries],
})
export class NotificationsModule {}

/** Worker side: outbox events → in-app notification records (+ `notification.created`). */
@Module({
  imports: [WorkerMessagingModule, OrderingQueriesModule],
  providers: [NotificationRecorder],
  exports: [NotificationRecorder],
})
export class NotificationsWorkerModule {}
