import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../../platform/messaging/event-handler.registry.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { OrderParties } from '../../ordering/ordering.public.js';
import { TicketParties } from '../../support/support.public.js';
import {
  NOTIFICATION_SOURCE_EVENTS,
  plan,
  storeCancellationType,
} from '../domain/notification-policy.js';

/** Outbox event announcing a new in-app notification (realtime turns it into a socket event). */
export const NOTIFICATION_CREATED = 'notification.created';

/**
 * Worker side of T-NOTIFY-001: records in-app notifications from outbox events.
 *
 * Transactional handlers: the rows and the `processed_messages` marker commit together, so an
 * event redelivered by BullMQ never notifies twice (the unique source key is a second guard).
 * Each new row also appends `notification.created` in the same transaction; external channels
 * (push, T-NOTIFY-003) will hang off that event, after the record exists (plan §17.3).
 */
@Injectable()
export class NotificationRecorder implements OnModuleInit {
  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly parties: OrderParties,
    private readonly outbox: OutboxWriter,
    private readonly tickets: TicketParties,
    private readonly merchants: MerchantQueries,
  ) {}

  onModuleInit(): void {
    for (const eventType of NOTIFICATION_SOURCE_EVENTS) {
      this.registry.register({
        kind: 'transactional',
        consumer: `notifications.${eventType}`,
        eventType,
        handle: async (event, tx) => {
          await this.record(event, tx);
        },
      });
    }
  }

  /** Records the notifications for one outbox event; returns the new ids (also used by tests). */
  async record(event: IntegrationEventJob, tx: TransactionClient): Promise<string[]> {
    const orderId = typeof event.payload['orderId'] === 'string' ? event.payload['orderId'] : null;
    const parties = orderId ? await this.parties.of(orderId, tx) : null;
    const ticketId =
      typeof event.payload['ticketId'] === 'string' ? event.payload['ticketId'] : null;
    const requester = ticketId ? await this.tickets.of(ticketId, tx) : null;
    // The store may have answered since the reminder was recorded: checked again, under a lock.
    const storeId =
      event.eventType === 'order.acceptance_reminder_due' && orderId
        ? await this.parties.waitingForStore(orderId, tx)
        : storeCancellationType(event, parties) ||
            event.eventType === 'claim.opened' ||
            event.eventType === 'claim.replacement_answered'
          ? (parties?.storeId ?? null)
          : null;
    const handlers = storeId ? await this.merchants.orderHandlers(storeId, tx) : [];
    const planned = plan(event, parties, requester, handlers);
    if (!planned.length) return [];

    const rows = await tx.notification.createManyAndReturn({
      data: planned.map((n) => ({
        userId: n.userId,
        app: n.app,
        type: n.type,
        data: n.data,
        sourceMessageId: event.messageId,
      })),
      skipDuplicates: true,
      select: { id: true, userId: true, app: true, type: true },
    });
    for (const row of rows) {
      await this.outbox.append(tx, {
        eventType: NOTIFICATION_CREATED,
        aggregateType: 'notification',
        aggregateId: row.id,
        payload: { notificationId: row.id, userId: row.userId, app: row.app, type: row.type },
      });
    }
    return rows.map((r) => r.id);
  }
}
