import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../database/prisma.service.js';
import type { IntegrationEventJob } from './outbox.types.js';

/**
 * Delivery is AT-LEAST-ONCE (ADR-0005). Handler code may run more than once for the same event
 * (redelivery, crash, lost job). Two handler kinds make that safe:
 *
 * - `transactional`: only database effects. They run inside a transaction together with the
 *   `processed_messages` marker, so their committed effects happen exactly once per
 *   (consumer, message). Never call external services from these.
 * - `external`: talk to providers (SMS, push, email, payment). They must be idempotent through
 *   their own state (e.g. a challenge/delivery row that records "sent") and pass a stable
 *   idempotency key to providers that support one. A duplicate send is possible and must be
 *   harmless.
 */
export interface TransactionalEventHandler {
  readonly kind: 'transactional';
  /** Unique, stable consumer name used for de-duplication, e.g. `ledger.order-delivered`. */
  readonly consumer: string;
  readonly eventType: string;
  handle(event: IntegrationEventJob, tx: TransactionClient): Promise<void>;
}

export interface ExternalEventHandler {
  readonly kind: 'external';
  readonly consumer: string;
  readonly eventType: string;
  handle(event: IntegrationEventJob): Promise<void>;
}

export type IntegrationEventHandler = TransactionalEventHandler | ExternalEventHandler;

/**
 * Modules register handlers for event types at startup (worker process only).
 * An event with no handler is acknowledged (and confirmed) without effect.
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
