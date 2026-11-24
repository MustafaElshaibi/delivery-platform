/** Name of the BullMQ queue that carries integration events published from the outbox. */
export const INTEGRATION_EVENTS_QUEUE = 'integration-events';

/** What a use case appends to the outbox inside its business transaction. */
export interface NewOutboxMessage {
  /** Stable event name, e.g. `order.created` (see docs/realtime-events.md / background-jobs.md). */
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  /**
   * Aggregate version AFTER the change (e.g. `orders.version`). Delivery order is not guaranteed;
   * consumers that apply state must ignore events older than what they have already applied.
   */
  aggregateVersion?: bigint;
  /** Minimal, PII-free payload; consumers re-read current state from the DB when needed. */
  payload: Record<string, unknown>;
  /** Correlation data, e.g. `{ requestId }`. */
  headers?: Record<string, string>;
}

/** Job data published to BullMQ for each outbox row. */
export interface IntegrationEventJob {
  messageId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  /** Decimal string (bigint is not JSON-serialisable) or null. */
  aggregateVersion: string | null;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  occurredAt: string;
}
