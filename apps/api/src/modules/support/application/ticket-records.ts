import { Injectable } from '@nestjs/common';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';

/** Outbox events of the module; payloads hold the ticket id and number only, never text. */
export const SUPPORT_TICKET_REPLIED = 'support.ticket_replied';
export const SUPPORT_TICKET_STATUS_CHANGED = 'support.ticket_status_changed';

export interface TicketActor {
  type: 'REQUESTER' | 'STAFF' | 'SYSTEM';
  userId: string | null;
  requestId: string | null;
}

export interface TicketChange {
  kind: 'STATUS' | 'ASSIGNEE' | 'PRIORITY';
  from: string | null;
  to: string | null;
  reason?: string | null;
}

interface TicketRef {
  id: string;
  number: bigint;
  requesterId: string | null;
  version: number;
}

const ACTIONS = {
  STATUS: 'support.ticket_status_changed',
  ASSIGNEE: 'support.ticket_assigned',
  PRIORITY: 'support.ticket_priority_changed',
} as const;

/** The side records of a ticket change, always written in the transaction of the change. */
@Injectable()
export class TicketRecords {
  constructor(
    private readonly audit: AuditLogService,
    private readonly outbox: OutboxWriter,
  ) {}

  /**
   * The history row and the audit row of one change. Free text (reasons, notes, messages) stays
   * in the module's own tables: audit metadata holds only the values that changed.
   */
  async changed(
    tx: TransactionClient,
    ticket: TicketRef,
    actor: TicketActor,
    change: TicketChange,
  ): Promise<void> {
    await this.event(tx, ticket.id, actor, change);
    await this.audit.record(
      {
        actorType: actor.userId ? 'USER' : 'SYSTEM',
        actorId: actor.userId,
        action: ACTIONS[change.kind],
        resourceType: 'support_ticket',
        resourceId: ticket.id,
        requestId: actor.requestId,
        metadata: { number: ticket.number.toString(), from: change.from, to: change.to },
      },
      tx,
    );
  }

  /** A new ticket: its first history row and the audit row. */
  async opened(
    tx: TransactionClient,
    ticket: TicketRef & { category: string; orderId: string | null },
    actor: TicketActor,
  ): Promise<void> {
    await this.event(tx, ticket.id, actor, { kind: 'STATUS', from: null, to: 'OPEN' });
    await this.audit.record(
      {
        actorType: actor.userId ? 'USER' : 'SYSTEM',
        actorId: actor.userId,
        action: 'support.ticket_opened',
        resourceType: 'support_ticket',
        resourceId: ticket.id,
        requestId: actor.requestId,
        metadata: {
          number: ticket.number.toString(),
          category: ticket.category,
          by: actor.type,
          orderId: ticket.orderId,
        },
      },
      tx,
    );
  }

  /** Tells the requester (through the notifications module) of a public reply or a resolution. */
  async announce(
    tx: TransactionClient,
    eventType: typeof SUPPORT_TICKET_REPLIED | typeof SUPPORT_TICKET_STATUS_CHANGED,
    ticket: TicketRef,
  ): Promise<void> {
    if (!ticket.requesterId) return;
    await this.outbox.append(tx, {
      eventType,
      aggregateType: 'support_ticket',
      aggregateId: ticket.id,
      aggregateVersion: BigInt(ticket.version),
      payload: { ticketId: ticket.id, ticketNumber: ticket.number.toString() },
    });
  }

  private async event(
    tx: TransactionClient,
    ticketId: string,
    actor: TicketActor,
    change: TicketChange,
  ): Promise<void> {
    await tx.supportTicketEvent.create({
      data: {
        ticketId,
        kind: change.kind,
        fromValue: change.from,
        toValue: change.to,
        actorType: actor.type,
        actorId: actor.userId,
        reason: change.reason ?? null,
      },
    });
  }
}
