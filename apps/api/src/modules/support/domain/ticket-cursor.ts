/** The opaque cursor of the queue order: the sort values of the last row of the page. */
import { DomainError } from '../../../common/errors/domain-error.js';
import { TICKET_PRIORITIES, type TicketPriority } from './ticket-state.js';

export interface QueuePosition {
  priority: TicketPriority;
  lastMessageAt: Date;
  id: string;
}

export function encodeQueueCursor(row: QueuePosition): string {
  return Buffer.from(`${row.priority}|${row.lastMessageAt.toISOString()}|${row.id}`).toString(
    'base64url',
  );
}

export function decodeQueueCursor(cursor: string): QueuePosition {
  const [priority, at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const lastMessageAt = new Date(at ?? '');
  if (
    !TICKET_PRIORITIES.includes(priority as TicketPriority) ||
    Number.isNaN(lastMessageAt.getTime()) ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id ?? '')
  ) {
    throw new DomainError('INVALID_INPUT', 'INVALID_CURSOR', 'The page cursor is not valid.', [
      { field: 'cursor', issue: 'unknown' },
    ]);
  }
  return { priority: priority as TicketPriority, lastMessageAt, id: id as string };
}
