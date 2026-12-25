import { Module } from '@nestjs/common';
import { MarketQueries } from '../geo/geo.public.js';
import { TemplateResolver } from './application/template-resolver.js';
import { UnreadNotifications } from './application/unread-notifications.js';

/**
 * Public contract of the notifications module for message senders (AGENTS.md §2): the published
 * text of a template, or null for "use your built-in text" (T-NOTIFY-002, ADR-0037). Importing
 * this module pulls in no controllers and nothing of the senders, so email, SMS and the in-app
 * list can all use it without a cycle.
 */
@Module({
  // A stateless reader of the geo module; importing GeoModule would bring its controllers.
  providers: [MarketQueries, TemplateResolver],
  exports: [TemplateResolver],
})
export class TemplatesCoreModule {}

/** Read-only: the unread records a module shows on its own screen until they are dismissed. */
@Module({ providers: [UnreadNotifications], exports: [UnreadNotifications] })
export class UnreadNotificationsModule {}

export {
  UnreadNotifications,
  type UnreadNotification,
} from './application/unread-notifications.js';
export { NotificationType } from './domain/notification-policy.js';
export { TemplateResolver, type RenderedTemplate } from './application/template-resolver.js';
export { KEY_OF_CODE_PURPOSE, KEY_OF_NOTICE } from './domain/template-registry.js';
