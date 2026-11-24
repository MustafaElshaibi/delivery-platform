import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../database/prisma.service.js';
import type { IntegrationEventJob } from './outbox.types.js';

export interface IntegrationEventHandler {
  /** Unique, stable consumer name used for de-duplication, e.g. `notifications.order-created`. */
  readonly consumer: string;
  readonly eventType: string;
  handle(event: IntegrationEventJob, tx: TransactionClient): Promise<void>;
}

/**
 * Modules register handlers for event types at startup (worker process only).
 * An event with no handler is acknowledged and dropped (logged at debug level).
 */
@Injectable()
export class EventHandlerRegistry {
  private readonly handlers = new Map<string, IntegrationEventHandler[]>();

  register(handler: IntegrationEventHandler): void {
    const existing = this.handlers.get(handler.eventType) ?? [];
    if (existing.some((h) => h.consumer === handler.consumer)) {
      throw new Error(`Duplicate consumer "${handler.consumer}" for ${handler.eventType}`);
    }
    this.handlers.set(handler.eventType, [...existing, handler]);
  }

  handlersFor(eventType: string): readonly IntegrationEventHandler[] {
    return this.handlers.get(eventType) ?? [];
  }
}
