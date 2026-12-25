import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  assertUnderHourlyQuota,
  quotaWindowStart,
} from '../../../platform/rate-limit/account-quota.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import {
  BODY_LENGTH,
  reopenDeadline,
  statusAfterRequesterReply,
  SUBJECT_LENGTH,
  type TicketCategory,
  ticketText,
  type TicketStatus,
  UNRESOLVED_STATUSES,
} from '../domain/ticket-state.js';
import type { MemberPrincipal } from '../../merchants/merchants.public.js';
import { type RequesterApp, SupportOrderAccess } from './support-order-access.js';
import { type TicketActor, TicketRecords } from './ticket-records.js';

/** The signed-in account and the application of its session: tickets belong to both. */
export interface Requester extends MemberPrincipal {
  app: RequesterApp;
  requestId: string | null;
}

export interface OwnTicketSummary {
  id: string;
  number: string;
  category: TicketCategory;
  status: TicketStatus;
  subject: string;
  orderId: string | null;
  createdAt: string;
  lastMessageAt: string;
}

/** What the requester sees: no staff names or ids, no internal notes, no priority. */
export interface OwnTicket extends OwnTicketSummary {
  resolvedAt: string | null;
  canReply: boolean;
  messages: { id: string; author: 'YOU' | 'SUPPORT'; body: string; createdAt: string }[];
}

export const ticketNotFound = () =>
  new DomainError('NOT_FOUND', 'SUPPORT_TICKET_NOT_FOUND', 'The ticket was not found.');

interface SummaryRow {
  id: string;
  number: bigint;
  category: TicketCategory;
  status: TicketStatus;
  subject: string;
  orderId: string | null;
  createdAt: Date;
  lastMessageAt: Date;
}

const summary = (t: SummaryRow): OwnTicketSummary => ({
  id: t.id,
  number: t.number.toString(),
  category: t.category,
  status: t.status,
  subject: t.subject,
  orderId: t.orderId,
  createdAt: t.createdAt.toISOString(),
  lastMessageAt: t.lastMessageAt.toISOString(),
});

/** Self-service tickets of the customer, courier and merchant applications. */
@Injectable()
export class RequesterTickets {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly idempotency: IdempotencyService,
    private readonly policies: PolicyResolver,
    private readonly orders: SupportOrderAccess,
    private readonly records: TicketRecords,
  ) {}

  async open(
    who: Requester,
    input: {
      category: TicketCategory;
      subject: string;
      body: string;
      orderId?: string | undefined;
    },
    key: string,
  ): Promise<OwnTicket> {
    const subject = ticketText(input.subject, 'subject', ...SUBJECT_LENGTH);
    const body = ticketText(input.body, 'body', ...BODY_LENGTH);
    const result = await this.idempotency.execute<OwnTicket>(
      {
        // The application is part of the scope: a replay never crosses applications (DC-002).
        scope: `user:${who.userId}:${who.app}`,
        operation: 'POST /api/v1/support/tickets',
        key,
        requestHash: hashRequest(input),
      },
      async (tx) => {
        const order = input.orderId ? await this.orders.requireOwn(who, input.orderId, tx) : null;
        const { maxOpenPerRequester } = await this.policies.require(
          'support.tickets',
          order ? { marketId: order.marketId } : {},
          tx,
        );
        // One account's creations are serialized, so parallel requests cannot pass the cap.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-open:${who.userId}`}))`;
        const open = await tx.supportTicket.count({
          where: { requesterId: who.userId, status: { in: [...UNRESOLVED_STATUSES] } },
        });
        if (open >= maxOpenPerRequester) {
          throw new DomainError(
            'RULE_VIOLATION',
            'SUPPORT_TOO_MANY_OPEN_TICKETS',
            'You already have the most open tickets allowed. Please reply to one of them.',
          );
        }
        assertUnderHourlyQuota(
          await tx.supportTicket.count({
            where: {
              openedBy: who.userId,
              requesterId: who.userId,
              createdAt: { gt: quotaWindowStart() },
            },
          }),
          this.env.ACCOUNT_SUPPORT_TICKETS_PER_HOUR,
          'SUPPORT_HOURLY_LIMIT',
          'You sent many support requests in a short time. Please try again later.',
        );
        const ticket = await tx.supportTicket.create({
          data: {
            requesterId: who.userId,
            requesterApp: who.app,
            openedBy: who.userId,
            marketId: order?.marketId ?? null,
            orderId: order?.orderId ?? null,
            category: input.category,
            subject,
          },
        });
        await tx.supportTicketMessage.create({
          data: {
            ticketId: ticket.id,
            authorType: 'REQUESTER',
            authorId: who.userId,
            visibility: 'PUBLIC',
            body,
          },
        });
        await this.records.opened(tx, ticket, this.actor(who));
        return { status: 201, body: await this.view(who, ticket.id, tx) };
      },
    );
    return result.body;
  }

  /** Newest first; a ticket of another application of the same account is not listed. */
  async list(
    who: Requester,
    options: { cursor?: string | undefined; limit?: number | undefined },
  ): Promise<{ items: OwnTicketSummary[]; nextCursor: string | null }> {
    const limit = options.limit ?? 20;
    const rows = await this.prisma.supportTicket.findMany({
      where: {
        requesterId: who.userId,
        requesterApp: who.app,
        ...(options.cursor ? { id: { lt: options.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return {
      items: page.map(summary),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  get(who: Requester, ticketId: string): Promise<OwnTicket> {
    return this.view(who, ticketId, this.prisma);
  }

  async reply(who: Requester, ticketId: string, text: string, key: string): Promise<OwnTicket> {
    const body = ticketText(text, 'body', ...BODY_LENGTH);
    const result = await this.idempotency.execute<OwnTicket>(
      {
        scope: `user:${who.userId}:${who.app}`,
        operation: `POST /api/v1/support/tickets/${ticketId}/messages`,
        key,
        requestHash: hashRequest({ body: text }),
      },
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM support_tickets WHERE id = ${ticketId}::uuid FOR UPDATE`;
        const ticket = await tx.supportTicket.findFirst({
          where: { id: ticketId, requesterId: who.userId, requesterApp: who.app },
        });
        if (!ticket) throw ticketNotFound();
        // One account's replies are serialized across its tickets, so the quota holds.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-reply:${who.userId}`}))`;
        assertUnderHourlyQuota(
          await tx.supportTicketMessage.count({
            where: {
              authorId: who.userId,
              authorType: 'REQUESTER',
              createdAt: { gt: quotaWindowStart() },
            },
          }),
          this.env.ACCOUNT_SUPPORT_MESSAGES_PER_HOUR,
          'SUPPORT_HOURLY_LIMIT',
          'You sent many support messages in a short time. Please try again later.',
        );
        const now = new Date();
        const { reopenWindowDays } = await this.window(ticket.marketId, tx);
        const status = statusAfterRequesterReply(
          ticket.status,
          ticket.resolvedAt,
          now,
          reopenWindowDays,
        );
        await tx.supportTicketMessage.create({
          data: {
            ticketId,
            authorType: 'REQUESTER',
            authorId: who.userId,
            visibility: 'PUBLIC',
            body,
          },
        });
        await tx.supportTicket.update({
          where: { id: ticketId },
          data: {
            status,
            lastMessageAt: now,
            version: { increment: 1 },
            ...(status === 'OPEN' && ticket.status === 'RESOLVED'
              ? { resolvedAt: null, resolvedBy: null, resolutionNote: null }
              : {}),
          },
        });
        if (status !== ticket.status) {
          await this.records.changed(tx, ticket, this.actor(who), {
            kind: 'STATUS',
            from: ticket.status,
            to: status,
          });
        }
        return { status: 201, body: await this.view(who, ticketId, tx) };
      },
    );
    return result.body;
  }

  private actor(who: Requester): TicketActor {
    return { type: 'REQUESTER', userId: who.userId, requestId: who.requestId };
  }

  private window(marketId: string | null, db: TransactionClient) {
    return this.policies.require('support.tickets', marketId ? { marketId } : {}, db);
  }

  private async view(who: Requester, ticketId: string, db: TransactionClient): Promise<OwnTicket> {
    const ticket = await db.supportTicket.findFirst({
      where: { id: ticketId, requesterId: who.userId, requesterApp: who.app },
      include: {
        messages: {
          // Internal notes are never even read for a requester.
          where: { visibility: 'PUBLIC' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, authorType: true, body: true, createdAt: true },
        },
      },
    });
    if (!ticket) throw ticketNotFound();
    let canReply = ticket.status !== 'CLOSED';
    if (ticket.status === 'RESOLVED' && ticket.resolvedAt) {
      const { reopenWindowDays } = await this.window(ticket.marketId, db);
      canReply = new Date() < reopenDeadline(ticket.resolvedAt, reopenWindowDays);
    }
    return {
      ...summary(ticket),
      resolvedAt: ticket.resolvedAt?.toISOString() ?? null,
      canReply,
      messages: ticket.messages.map((m) => ({
        id: m.id,
        author: m.authorType === 'REQUESTER' ? ('YOU' as const) : ('SUPPORT' as const),
        body: m.body,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }
}
