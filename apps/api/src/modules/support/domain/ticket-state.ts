/**
 * The support ticket state machine and its text rules (T-SUPPORT-001, ADR-0040). Pure: no
 * NestJS, Prisma or I/O. A ticket links to an order and an account; no transition here (or
 * anywhere in the module) changes an order, payment, refund, delivery or role.
 */
import { DomainError } from '../../../common/errors/domain-error.js';

export const TICKET_CATEGORIES = [
  'ORDER',
  'DELIVERY',
  'PAYMENT',
  'ACCOUNT',
  'MERCHANT',
  'COURIER',
  'OTHER',
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

/** Lowest first, the same order as the database enum. */
export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
  'WAITING_REQUESTER',
  'RESOLVED',
  'CLOSED',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** Statuses that count against the requester's open-ticket cap. */
export const UNRESOLVED_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_REQUESTER'] as const;

/** What staff may do; a requester's reply follows {@link statusAfterRequesterReply}. */
const STAFF_TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  OPEN: ['IN_PROGRESS', 'WAITING_REQUESTER', 'RESOLVED'],
  IN_PROGRESS: ['WAITING_REQUESTER', 'RESOLVED'],
  WAITING_REQUESTER: ['IN_PROGRESS', 'RESOLVED'],
  RESOLVED: ['OPEN', 'CLOSED'],
  CLOSED: [],
};

export function nextStaffStatuses(from: TicketStatus, hasRequester: boolean): TicketStatus[] {
  return STAFF_TRANSITIONS[from].filter((to) => hasRequester || to !== 'WAITING_REQUESTER');
}

export const ticketClosed = () =>
  new DomainError('CONFLICT', 'SUPPORT_TICKET_CLOSED', 'This ticket is closed.');

const invalid = (field: string, issue: string) =>
  new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Request validation failed.', [
    { field, issue },
  ]);

/**
 * Trimmed text of `min` to `max` characters, counted like PostgreSQL counts them (code points).
 * NUL is refused: PostgreSQL text cannot hold it.
 */
export function ticketText(value: string, field: string, min: number, max: number): string {
  const text = value.trim();
  const length = [...text].length;
  if (length < min || length > max || text.includes('\u0000')) {
    throw invalid(field, `${min} to ${max} characters`);
  }
  return text;
}

export const SUBJECT_LENGTH = [3, 140] as const;
export const BODY_LENGTH = [1, 4000] as const;
export const NOTE_LENGTH = [3, 1000] as const;

export interface StaffTransition {
  from: TicketStatus;
  to: TicketStatus;
  hasRequester: boolean;
  reason?: string | undefined;
  resolutionNote?: string | undefined;
}

/**
 * Checks a status change by staff: an allowed step, a resolution note when resolving, a reason
 * when reopening, and nobody to wait for on a ticket without a requester.
 */
export function checkStaffTransition(t: StaffTransition): {
  reason: string | null;
  resolutionNote: string | null;
} {
  if (t.from === 'CLOSED') throw ticketClosed();
  if (!STAFF_TRANSITIONS[t.from].includes(t.to)) {
    throw new DomainError(
      'CONFLICT',
      'SUPPORT_TICKET_TRANSITION_NOT_ALLOWED',
      `A ${t.from} ticket cannot become ${t.to}.`,
    );
  }
  if (t.to === 'WAITING_REQUESTER' && !t.hasRequester) throw noRequester();
  const reason = t.reason?.trim() ? ticketText(t.reason, 'reason', ...NOTE_LENGTH) : null;
  if (t.from === 'RESOLVED' && t.to === 'OPEN' && !reason) {
    throw invalid('reason', 'required to reopen a ticket');
  }
  if (t.to === 'RESOLVED') {
    return {
      reason,
      resolutionNote: ticketText(t.resolutionNote ?? '', 'resolutionNote', ...NOTE_LENGTH),
    };
  }
  return { reason, resolutionNote: null };
}

export const noRequester = () =>
  new DomainError(
    'RULE_VIOLATION',
    'SUPPORT_NO_REQUESTER',
    'This ticket has no requester: only internal notes are possible.',
  );

/** Until when a requester's reply reopens a resolved ticket (exclusive). */
export function reopenDeadline(resolvedAt: Date, windowDays: number): Date {
  return new Date(resolvedAt.getTime() + windowDays * 86_400_000);
}

/**
 * The status after the requester replies: waiting tickets come back to work, resolved ones reopen
 * inside the window, and a closed ticket (or one past the window) takes no reply.
 */
export function statusAfterRequesterReply(
  status: TicketStatus,
  resolvedAt: Date | null,
  now: Date,
  windowDays: number,
): TicketStatus {
  switch (status) {
    case 'CLOSED':
      throw ticketClosed();
    case 'RESOLVED':
      if (!resolvedAt || now >= reopenDeadline(resolvedAt, windowDays)) {
        throw new DomainError(
          'CONFLICT',
          'SUPPORT_TICKET_REOPEN_EXPIRED',
          'This ticket was resolved too long ago to reopen. Please open a new one.',
        );
      }
      return 'OPEN';
    case 'WAITING_REQUESTER':
      return 'IN_PROGRESS';
    default:
      return status;
  }
}
