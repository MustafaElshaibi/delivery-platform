import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../database/prisma.service.js';
import type { NewOutboxMessage } from './outbox.types.js';

/**
 * Appends events to the transactional outbox (plan §13.2). MUST be called with the same
 * transaction client as the business change, so the event exists if and only if the change
 * was committed.
 */
@Injectable()
export class OutboxWriter {
  async append(tx: TransactionClient, message: NewOutboxMessage): Promise<string> {
    const row = await tx.outboxMessage.create({
      data: {
        eventType: message.eventType,
        aggregateType: message.aggregateType,
        aggregateId: message.aggregateId,
        aggregateVersion: message.aggregateVersion ?? null,
        payload: message.payload as object,
        headers: message.headers ?? {},
      },
      select: { id: true },
    });
    return row.id;
  }
}
