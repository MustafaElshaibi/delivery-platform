import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { DeliveryQueriesModule } from '../delivery/delivery.public.js';
import { MerchantQueriesModule } from '../merchants/merchants.public.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { SupportQueriesModule } from '../support/support.public.js';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { DeviceTokenRevoker } from './application/device-token-revoker.js';
import { DeviceTokenService } from './application/device-token.service.js';
import { OfferPushDelivery } from './application/offer-push.js';
import { PushDelivery } from './application/push-delivery.js';
import { PushProvider } from './application/push-provider.js';
import { FcmPushProvider } from './infrastructure/fcm-push.provider.js';
import { PushQueue } from './infrastructure/push-queue.js';
import { DeviceTokensController } from './presentation/device-tokens.controller.js';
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
  imports: [TemplatesCoreModule, OrderingQueriesModule],
  controllers: [
    NotificationsController,
    DeviceTokensController,
    AdminNotificationTemplatesController,
  ],
  providers: [NotificationService, DeviceTokenService, TemplateAdminService, MarketQueries],
})
export class NotificationsModule {}

/**
 * Worker side: outbox events → in-app notification records (+ `notification.created`), push
 * delivery of those records (T-NOTIFY-003) and revoking device tokens of ended sessions.
 */
@Module({
  imports: [
    WorkerMessagingModule,
    OrderingQueriesModule,
    SupportQueriesModule,
    MerchantQueriesModule,
    DeliveryQueriesModule,
    TemplatesCoreModule,
  ],
  providers: [
    NotificationRecorder,
    DeviceTokenRevoker,
    PushDelivery,
    OfferPushDelivery,
    PushQueue,
    {
      // Credentials come from the environment; without them the provider is inert (ADR-0039).
      provide: PushProvider,
      inject: [APP_ENV],
      useFactory: (env: AppEnv): PushProvider =>
        new FcmPushProvider(env.FIREBASE_SERVICE_ACCOUNT_JSON),
    },
  ],
  exports: [NotificationRecorder],
})
export class NotificationsWorkerModule {}
