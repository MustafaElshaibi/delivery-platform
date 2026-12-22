import { Module } from '@nestjs/common';
import { NotificationPayloadRetention } from './infrastructure/notification-payload-retention.js';

/** Registers the notification content purge in both the API and the worker (T-OPS-006). */
@Module({ providers: [NotificationPayloadRetention] })
export class NotificationsRetentionModule {}
