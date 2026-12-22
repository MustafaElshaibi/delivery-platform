import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  type Prisma,
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { AccountDirectory, AccountQueries, Permission } from '../../identity/identity.public.js';
import { decodeQueueCursor, encodeQueueCursor } from '../domain/ticket-cursor.js';
import {
  BODY_LENGTH,
  checkStaffTransition,
  nextStaffStatuses,
  noRequester,
  SUBJECT_LENGTH,
  type TicketCategory,
  ticketClosed,
  type TicketPriority,
  TICKET_PRIORITIES,
  ticketText,
  type TicketStatus,
} from '../domain/ticket-state.js';
import { type RequesterApp, SupportOrderAccess } from './support-order-access.js';
import { ticketNotFound } from './requester-tickets.service.js';
import {
  SUPPORT_TICKET_REPLIED,
  SUPPORT_TICKET_STATUS_CHANGED,
  type TicketActor,
  TicketRecords,
} from './ticket-records.js';

export interface Staff {
  userId: string;
  requestId: string | null;
}

export type TicketSort = 'newest' | 'queue';

export interface TicketFilters {
  status?: TicketStatus | undefined;
  category?: TicketCategory | undefined;
  priority?: TicketPriority | undefined;
  /** A user id, `me` or `none`. */
  assignee?: string | undefined;
  orderId?: string | undefined;
  requesterId?: string | undefined;
  number?: string | undefined;
  sort?: TicketSort | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export interface TicketRow {
  id: string;
  number: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  requesterId: string | null;
  requesterApp: string | null;
  requesterName: string | null;
  orderId: string | null;
  marketId: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  createdAt: Date;
  lastMessageAt: Date;
  version: number;
}

export interface TicketDetail extends TicketRow {
  openedById: string;
  openedByName: string | null;
  resolutionNote: string | null;
  resolvedByName: string | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  nextStatuses: TicketStatus[];
  messages: {
    id: string;
    authorType: string;
    authorName: string | null;
    visibility: 'PUBLIC' | 'INTERNAL';
    body: string;
    createdAt: Date;
  }[];
  events: {
    id: string;
    kind: string;
    from: string | null;
    to: string | null;
    actorType: string;
    actorName: string | null;
    reason: string | null;
    createdAt: Date;
  }[];
}

export interface OpenByStaff {
  category: TicketCategory;
  subject: string;
  body: string;
  visibility?: 'PUBLIC' | 'INTERNAL' | undefined;
  priority?: TicketPriority | undefined;
  orderId?: string | undefined;
  requesterId?: string | undefined;
  requesterApp?: RequesterApp | undefined;
}

type TicketRecord = Prisma.SupportTicketGetPayload<object>;

const changedUnderneath = () =>
  new DomainError(
    'CONFLICT',
    'SUPPORT_TICKET_CHANGED',
    'The ticket changed since you opened it. Reload and try again.',
  );

/**
 * The staff side of support (plan §5.1): read every ticket, add notes and replies, assign,
 * prioritise and move. Nothing here touches money, orders, deliveries or roles.
 */
@Injectable()
export class SupportDesk {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly orders: SupportOrderAccess,
    private readonly records: TicketRecords,
    private readonly accounts: AccountQueries,
    private readonly directory: AccountDirectory,
  ) {}

  /**
   * `newest` (default): by opening time, latest first. `queue`: URGENT first, then the ticket
   * whose last visible message is oldest (the longest waiting).
   */
  async list(
    staff: Staff,
    filters: TicketFilters,
  ): Promise<{ items: TicketRow[]; nextCursor: string | null }> {
    const limit = filters.limit ?? 50;
    const sort = filters.sort ?? 'newest';
    const where: Prisma.SupportTicketWhereInput[] = [
      {
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.category ? { category: filters.category } : {}),
        ...(filters.priority ? { priority: filters.priority } : {}),
        ...(filters.orderId ? { orderId: filters.orderId } : {}),
        ...(filters.requesterId ? { requesterId: filters.requesterId } : {}),
        ...(filters.number ? { number: BigInt(filters.number) } : {}),
        ...(filters.assignee
          ? {
              assigneeId:
                filters.assignee === 'none'
                  ? null
                  : filters.assignee === 'me'
                    ? staff.userId
                    : filters.assignee,
            }
          : {}),
      },
    ];
    if (filters.cursor) where.push(this.after(sort, filters.cursor));
    const rows = await this.prisma.supportTicket.findMany({
      where: { AND: where },
      orderBy:
        sort === 'queue'
          ? [{ priority: 'desc' }, { lastMessageAt: 'asc' }, { id: 'asc' }]
          : [{ id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = rows.length > limit ? page.at(-1) : undefined;
    const names = await this.names(page.flatMap((t) => [t.requesterId, t.assigneeId]));
    return {
      items: page.map((t) => this.row(t, names)),
      nextCursor: last ? (sort === 'queue' ? encodeQueueCursor(last) : last.id) : null,
    };
  }

  async get(ticketId: string): Promise<TicketDetail> {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        messages: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!ticket) throw ticketNotFound();
    // Display names only, in one lookup: never a phone number or email.
    const names = await this.names([
      ticket.requesterId,
      ticket.assigneeId,
      ticket.openedBy,
      ticket.resolvedBy,
      ...ticket.messages.map((m) => m.authorId),
      ...ticket.events.flatMap((e) => [
        e.actorId,
        ...(e.kind === 'ASSIGNEE' ? [e.fromValue, e.toValue] : []),
      ]),
    ]);
    const name = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    return {
      ...this.row(ticket, names),
      openedById: ticket.openedBy,
      openedByName: name(ticket.openedBy),
      resolutionNote: ticket.resolutionNote,
      resolvedByName: name(ticket.resolvedBy),
      resolvedAt: ticket.resolvedAt,
      closedAt: ticket.closedAt,
      nextStatuses: nextStaffStatuses(ticket.status, ticket.requesterId !== null),
      messages: ticket.messages.map((m) => ({
        id: m.id,
        authorType: m.authorType,
        authorName: name(m.authorId),
        visibility: m.visibility,
        body: m.body,
        createdAt: m.createdAt,
      })),
      events: ticket.events.map((e) => {
        const person = (value: string | null) =>
          e.kind === 'ASSIGNEE' && value ? (names.get(value) ?? value) : value;
        return {
          id: e.id,
          kind: e.kind,
          from: person(e.fromValue),
          to: person(e.toValue),
          actorType: e.actorType,
          actorName: name(e.actorId),
          reason: e.reason,
          createdAt: e.createdAt,
        };
      }),
    };
  }

  /** A staff ticket: for a requester, or a note-only ticket (about an order or not). */
  async open(staff: Staff, input: OpenByStaff, key: string) {
    const subject = ticketText(input.subject, 'subject', ...SUBJECT_LENGTH);
    const body = ticketText(input.body, 'body', ...BODY_LENGTH);
    const visibility = input.visibility ?? 'INTERNAL';
    if ((input.requesterId === undefined) !== (input.requesterApp === undefined)) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Request validation failed.', [
        { field: 'requesterApp', issue: 'requesterId and requesterApp go together' },
      ]);
    }
    if (visibility === 'PUBLIC' && !input.requesterId) throw noRequester();
    const result = await this.idempotency.execute<{ id: string; number: string }>(
      {
        scope: `user:${staff.userId}`,
        operation: 'POST /api/v1/admin/support/tickets',
        key,
        requestHash: hashRequest(input),
      },
      async (tx) => {
        const order = input.orderId ? await this.orders.require(input.orderId, tx) : null;
        if (input.requesterId && input.requesterApp) {
          if (!(await this.accounts.mayUseApp(input.requesterId, input.requesterApp, tx))) {
            throw new DomainError(
              'RULE_VIOLATION',
              'SUPPORT_REQUESTER_NOT_ELIGIBLE',
              'This account cannot use that application.',
            );
          }
          // Never show one account's order on another account's ticket.
          if (
            order &&
            !(await this.orders.relates(input.requesterId, input.requesterApp, order, tx))
          ) {
            throw new DomainError(
              'RULE_VIOLATION',
              'SUPPORT_REQUESTER_NOT_ON_ORDER',
              'This order does not concern that account.',
            );
          }
        }
        const ticket = await tx.supportTicket.create({
          data: {
            requesterId: input.requesterId ?? null,
            requesterApp: input.requesterApp ?? null,
            openedBy: staff.userId,
            marketId: order?.marketId ?? null,
            orderId: order?.orderId ?? null,
            category: input.category,
            priority: input.priority ?? 'NORMAL',
            subject,
          },
        });
        await tx.supportTicketMessage.create({
          data: {
            ticketId: ticket.id,
            authorType: 'STAFF',
            authorId: staff.userId,
            visibility,
            body,
          },
        });
        await this.records.opened(tx, ticket, this.actor(staff));
        if (visibility === 'PUBLIC') {
          await this.records.announce(tx, SUPPORT_TICKET_REPLIED, ticket);
        }
        return { status: 201, body: { id: ticket.id, number: ticket.number.toString() } };
      },
    );
    return result.body;
  }

  /**
   * A reply (PUBLIC, the requester is notified) or an internal note. A note leaves the ticket row
   * alone, so nothing the requester can see (not even its timestamps) shows that it exists.
   */
  async addMessage(
    staff: Staff,
    ticketId: string,
    input: { body: string; visibility: 'PUBLIC' | 'INTERNAL' },
    key: string,
  ) {
    const body = ticketText(input.body, 'body', ...BODY_LENGTH);
    const result = await this.idempotency.execute<{ ticketId: string; messageId: string }>(
      {
        scope: `user:${staff.userId}`,
        operation: `POST /api/v1/admin/support/tickets/${ticketId}/messages`,
        key,
        requestHash: hashRequest(input),
      },
      async (tx) => {
        const ticket = await this.lock(ticketId, tx);
        if (input.visibility === 'PUBLIC') {
          if (!ticket.requesterId) throw noRequester();
          if (ticket.status === 'CLOSED') throw ticketClosed();
        }
        const message = await tx.supportTicketMessage.create({
          data: {
            ticketId,
            authorType: 'STAFF',
            authorId: staff.userId,
            visibility: input.visibility,
            body,
          },
        });
        if (input.visibility === 'PUBLIC') {
          const updated = await tx.supportTicket.update({
            where: { id: ticketId },
            data: { lastMessageAt: new Date(), version: { increment: 1 } },
          });
          await this.records.announce(tx, SUPPORT_TICKET_REPLIED, updated);
        }
        return { status: 201, body: { ticketId, messageId: message.id } };
      },
    );
    return result.body;
  }

  /** Assigns to an active staff account that may manage tickets, or unassigns (null). */
  async assign(
    staff: Staff,
    ticketId: string,
    input: { assigneeId: string | null; expectedVersion: number },
  ): Promise<TicketDetail> {
    await this.prisma.$transaction(async (tx) => {
      const ticket = await this.lockForChange(ticketId, input.expectedVersion, tx);
      if (ticket.assigneeId === input.assigneeId) return;
      if (
        input.assigneeId &&
        !(await this.accounts.staffHolds(input.assigneeId, Permission.SUPPORT_MANAGE, tx))
      ) {
        throw new DomainError(
          'RULE_VIOLATION',
          'SUPPORT_ASSIGNEE_NOT_ELIGIBLE',
          'Tickets can only be assigned to active support staff.',
        );
      }
      await tx.supportTicket.update({
        where: { id: ticketId },
        data: { assigneeId: input.assigneeId, version: { increment: 1 } },
      });
      await this.records.changed(tx, ticket, this.actor(staff), {
        kind: 'ASSIGNEE',
        from: ticket.assigneeId,
        to: input.assigneeId,
      });
    });
    return this.get(ticketId);
  }

  async setPriority(
    staff: Staff,
    ticketId: string,
    input: { priority: TicketPriority; expectedVersion: number; reason?: string | undefined },
  ): Promise<TicketDetail> {
    const reason = input.reason?.trim() ? ticketText(input.reason, 'reason', 3, 1000) : null;
    await this.prisma.$transaction(async (tx) => {
      const ticket = await this.lockForChange(ticketId, input.expectedVersion, tx);
      if (ticket.priority === input.priority) return;
      await tx.supportTicket.update({
        where: { id: ticketId },
        data: { priority: input.priority, version: { increment: 1 } },
      });
      await this.records.changed(tx, ticket, this.actor(staff), {
        kind: 'PRIORITY',
        from: ticket.priority,
        to: input.priority,
        reason,
      });
    });
    return this.get(ticketId);
  }

  async setStatus(
    staff: Staff,
    ticketId: string,
    input: {
      status: TicketStatus;
      expectedVersion: number;
      reason?: string | undefined;
      resolutionNote?: string | undefined;
    },
  ): Promise<TicketDetail> {
    await this.prisma.$transaction(async (tx) => {
      const ticket = await this.lockForChange(ticketId, input.expectedVersion, tx);
      const { reason, resolutionNote } = checkStaffTransition({
        from: ticket.status,
        to: input.status,
        hasRequester: ticket.requesterId !== null,
        reason: input.reason,
        resolutionNote: input.resolutionNote,
      });
      const now = new Date();
      const updated = await tx.supportTicket.update({
        where: { id: ticketId },
        data: {
          status: input.status,
          version: { increment: 1 },
          ...(input.status === 'RESOLVED'
            ? { resolutionNote, resolvedBy: staff.userId, resolvedAt: now }
            : {}),
          ...(input.status === 'OPEN'
            ? { resolutionNote: null, resolvedBy: null, resolvedAt: null }
            : {}),
          ...(input.status === 'CLOSED' ? { closedAt: now } : {}),
        },
      });
      await this.records.changed(tx, ticket, this.actor(staff), {
        kind: 'STATUS',
        from: ticket.status,
        to: input.status,
        reason,
      });
      if (input.status === 'RESOLVED') {
        await this.records.announce(tx, SUPPORT_TICKET_STATUS_CHANGED, updated);
      }
    });
    return this.get(ticketId);
  }

  private actor(staff: Staff): TicketActor {
    return { type: 'STAFF', userId: staff.userId, requestId: staff.requestId };
  }

  private async lock(ticketId: string, tx: TransactionClient): Promise<TicketRecord> {
    await tx.$queryRaw`SELECT id FROM support_tickets WHERE id = ${ticketId}::uuid FOR UPDATE`;
    const ticket = await tx.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw ticketNotFound();
    return ticket;
  }

  /** Optimistic concurrency under the row lock: one of two competing changes wins. */
  private async lockForChange(
    ticketId: string,
    expectedVersion: number,
    tx: TransactionClient,
  ): Promise<TicketRecord> {
    const ticket = await this.lock(ticketId, tx);
    if (ticket.version !== expectedVersion) throw changedUnderneath();
    if (ticket.status === 'CLOSED') throw ticketClosed();
    return ticket;
  }

  private after(sort: TicketSort, cursor: string): Prisma.SupportTicketWhereInput {
    if (sort === 'newest') return { id: { lt: this.newestCursor(cursor) } };
    const at = decodeQueueCursor(cursor);
    const lower = TICKET_PRIORITIES.slice(0, TICKET_PRIORITIES.indexOf(at.priority));
    return {
      OR: [
        { priority: { in: lower } },
        { priority: at.priority, lastMessageAt: { gt: at.lastMessageAt } },
        { priority: at.priority, lastMessageAt: at.lastMessageAt, id: { gt: at.id } },
      ],
    };
  }

  private newestCursor(cursor: string): string {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(cursor)) {
      throw new DomainError('INVALID_INPUT', 'INVALID_CURSOR', 'The page cursor is not valid.', [
        { field: 'cursor', issue: 'unknown' },
      ]);
    }
    return cursor;
  }

  private names(ids: (string | null)[]): Promise<Map<string, string>> {
    return this.directory.displayNames([...new Set(ids.filter((id): id is string => !!id))]);
  }

  private row(t: TicketRecord, names: Map<string, string>): TicketRow {
    return {
      id: t.id,
      number: t.number.toString(),
      subject: t.subject,
      category: t.category,
      priority: t.priority,
      status: t.status,
      requesterId: t.requesterId,
      requesterApp: t.requesterApp,
      requesterName: t.requesterId ? (names.get(t.requesterId) ?? null) : null,
      orderId: t.orderId,
      marketId: t.marketId,
      assigneeId: t.assigneeId,
      assigneeName: t.assigneeId ? (names.get(t.assigneeId) ?? null) : null,
      createdAt: t.createdAt,
      lastMessageAt: t.lastMessageAt,
      version: t.version,
    };
  }
}
