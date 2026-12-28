import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import {
  assertUnderHourlyQuota,
  quotaWindowStart,
} from '../../../platform/rate-limit/account-quota.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { AccountQueries } from '../../identity/identity.public.js';
import { LivePublisher, RealtimeEvent, rooms } from '../../realtime/realtime.public.js';
import { firstNameOf, type MessageAuthor, messageText } from '../domain/courier-contact.js';
import { ACTIVE_STATUSES, type DeliveryStatus } from '../domain/delivery-state.js';
import { FulfilmentRegistry } from './fulfilment-port.js';

/** The outbox event of a new message. It carries ids only, never the text. */
export const DELIVERY_MESSAGE_SENT = 'delivery.message_sent';

/** What the customer may know of the courier who holds their order now. */
export interface CourierContactView {
  /** The first name only; null when the market hides it. */
  name: string | null;
  vehicleType: string;
  /** The courier's own number; null when the market allows no calls. */
  phone: string | null;
  chat: boolean;
  /** Messages of the courier the customer has not seen. */
  unread: number;
}

export interface MessageThreadView {
  /** Whether a message can be sent now. */
  open: boolean;
  /** Empty once the delivery ended or another courier took over. */
  messages: { id: string; mine: boolean; body: string; createdAt: Date; seen: boolean }[];
}

export interface StaffMessageView {
  id: string;
  author: MessageAuthor;
  /** The courier of the assignment the message belongs to. */
  courierId: string;
  /** null: erased after the retention period. */
  body: string | null;
  createdAt: Date;
}

/** One side of a conversation: the customer names their order, the courier their delivery. */
export type ChatParty =
  | { author: 'CUSTOMER'; userId: string; orderId: string }
  | { author: 'COURIER'; userId: string; deliveryId: string };

interface Current {
  deliveryId: string;
  orderId: string;
  marketId: string;
  assignmentId: string;
  courierId: string;
}

const closed = () =>
  new DomainError(
    'CONFLICT',
    'DELIVERY_CHAT_CLOSED',
    'Messages are only possible while the courier has the order.',
  );

/** More than a delivery needs; the newest are kept when there are more. */
const THREAD_LIMIT = 200;

/**
 * How the customer and the courier of an order reach each other (T-DELIVERY-015, D-172): the
 * first name, a call to the courier's number and short messages. All of it exists only while that
 * courier holds the order (D-023): a new courier never sees what was written to the one before.
 */
@Injectable()
export class CourierContactService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly policies: PolicyResolver,
    private readonly accounts: AccountQueries,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxWriter,
    private readonly live: LivePublisher,
    private readonly audit: AuditLogService,
  ) {}

  /** The caller has checked that the order is the customer's own. Null: no courier holds it. */
  async forCustomer(orderId: string, customerId: string): Promise<CourierContactView | null> {
    const current = await this.current(this.prisma, {
      author: 'CUSTOMER',
      userId: customerId,
      orderId,
    });
    if (!current) return null;
    const [rules, profile, account] = await Promise.all([
      this.rules(current.marketId, this.prisma),
      this.prisma.courierProfile.findUniqueOrThrow({
        where: { userId: current.courierId },
        select: { vehicleType: true },
      }),
      this.accounts.contact(current.courierId),
    ]);
    return {
      name: rules.showName && account ? firstNameOf(account.displayName) : null,
      vehicleType: profile.vehicleType,
      phone: rules.call ? (account?.phone ?? null) : null,
      chat: rules.chat,
      unread: rules.chat ? await this.unread(current.assignmentId, 'COURIER') : 0,
    };
  }

  /** For the courier's delivery card. */
  async forCourier(delivery: {
    marketId: string;
    assignmentId: string | null;
  }): Promise<{ chat: boolean; unread: number }> {
    const { chat } = await this.rules(delivery.marketId, this.prisma);
    return {
      chat: chat && delivery.assignmentId !== null,
      unread:
        chat && delivery.assignmentId ? await this.unread(delivery.assignmentId, 'CUSTOMER') : 0,
    };
  }

  async thread(party: ChatParty, db: TransactionClient = this.prisma): Promise<MessageThreadView> {
    const current = await this.current(db, party);
    if (!current || !(await this.rules(current.marketId, db)).chat) {
      return { open: false, messages: [] };
    }
    const rows = await db.deliveryMessage.findMany({
      where: { assignmentId: current.assignmentId, erasedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: THREAD_LIMIT,
    });
    return {
      open: true,
      messages: rows.reverse().map((m) => ({
        id: m.id,
        mine: m.author === party.author,
        body: m.body ?? '',
        createdAt: m.createdAt,
        seen: m.seenAt !== null,
      })),
    };
  }

  async send(party: ChatParty, raw: string, key: string): Promise<MessageThreadView> {
    const body = messageText(raw);
    await this.idempotency.execute<{ messageId: string }>(
      {
        scope: `user:${party.userId}`,
        operation: `POST /api/v1/${subject(party)}/messages`,
        key,
        requestHash: hashRequest({ body: raw }),
      },
      async (tx) => ({
        status: 201,
        body: { messageId: await this.write(tx, party, body) },
      }),
    );
    // Read after the commit, so that a stored response never keeps the text of messages.
    return this.thread(party);
  }

  /** Marks what the other side wrote as seen, up to the message the screen showed last. */
  async seen(party: ChatParty, lastMessageId: string): Promise<void> {
    const current = await this.current(this.prisma, party);
    if (!current) return;
    const other: MessageAuthor = party.author === 'CUSTOMER' ? 'COURIER' : 'CUSTOMER';
    const last = await this.prisma.deliveryMessage.findFirst({
      where: { id: lastMessageId, assignmentId: current.assignmentId },
      select: { createdAt: true },
    });
    if (!last) return;
    const { count } = await this.prisma.deliveryMessage.updateMany({
      where: {
        assignmentId: current.assignmentId,
        author: other,
        seenAt: null,
        createdAt: { lte: last.createdAt },
      },
      data: { seenAt: new Date() },
    });
    if (count === 0) return;
    const reader =
      other === 'COURIER'
        ? current.courierId
        : await this.fulfilment.get().customerOf(this.prisma, current.orderId);
    this.live.emit(rooms.user(reader), RealtimeEvent.messagesChanged, {
      deliveryId: current.deliveryId,
      orderId: current.orderId,
    });
  }

  /** For a complaint: every conversation of the delivery, with each courier it had. Audited. */
  async forStaff(
    deliveryId: string,
    actor: { userId: string; requestId: string | null },
  ): Promise<StaffMessageView[]> {
    const rows = await this.prisma.deliveryMessage.findMany({
      where: { deliveryId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        author: true,
        body: true,
        createdAt: true,
        assignment: { select: { courierId: true } },
      },
    });
    if (!rows.length && (await this.prisma.delivery.count({ where: { id: deliveryId } })) === 0) {
      throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
    }
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.userId,
      action: 'delivery.messages_viewed',
      resourceType: 'delivery',
      resourceId: deliveryId,
      requestId: actor.requestId,
      metadata: { messages: rows.length },
    });
    return rows.map(({ assignment, ...m }) => ({ ...m, courierId: assignment.courierId }));
  }

  private async write(tx: TransactionClient, party: ChatParty, body: string): Promise<string> {
    const current = await this.current(tx, party, true);
    if (!current || !(await this.rules(current.marketId, tx)).chat) throw closed();
    // One account's messages are serialized, so parallel requests cannot pass the limit.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`delivery-message:${party.userId}`}))`;
    assertUnderHourlyQuota(
      await tx.deliveryMessage.count({
        where: { authorId: party.userId, createdAt: { gt: quotaWindowStart() } },
      }),
      this.env.ACCOUNT_DELIVERY_MESSAGES_PER_HOUR,
      'DELIVERY_MESSAGES_HOURLY_LIMIT',
      'You sent many messages in a short time. Please try again later.',
    );
    // Several unread messages are one notification.
    const waiting = await tx.deliveryMessage.count({
      where: { assignmentId: current.assignmentId, author: party.author, seenAt: null },
    });
    const message = await tx.deliveryMessage.create({
      data: {
        deliveryId: current.deliveryId,
        assignmentId: current.assignmentId,
        author: party.author,
        authorId: party.userId,
        body,
      },
      select: { id: true },
    });
    await this.outbox.append(tx, {
      eventType: DELIVERY_MESSAGE_SENT,
      aggregateType: 'delivery',
      aggregateId: current.deliveryId,
      payload: {
        messageId: message.id,
        deliveryId: current.deliveryId,
        orderId: current.orderId,
        courierId: current.courierId,
        author: party.author,
        firstUnread: waiting === 0,
      },
    });
    return message.id;
  }

  /**
   * The delivery this side takes part in now, or null. A courier who never had the delivery gets
   * the same 404 as for an unknown one. With [lock] the assignment cannot end before the commit.
   */
  private async current(
    db: TransactionClient,
    party: ChatParty,
    lock = false,
  ): Promise<Current | null> {
    const found = await db.delivery.findFirst({
      where: party.author === 'CUSTOMER' ? { orderId: party.orderId } : { id: party.deliveryId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (party.author === 'COURIER') {
      const mine = await db.deliveryAssignment.count({
        where: { deliveryId: party.deliveryId, courierId: party.userId },
      });
      if (!found || mine === 0) {
        throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
      }
    }
    if (!found) return null;
    if (lock) {
      await db.$queryRaw`SELECT id FROM deliveries WHERE id = ${found.id}::uuid FOR SHARE`;
    }
    const d = await db.delivery.findUniqueOrThrow({
      where: { id: found.id },
      select: {
        id: true,
        orderId: true,
        marketId: true,
        status: true,
        courierId: true,
        assignmentId: true,
      },
    });
    if (!d.courierId || !d.assignmentId || !ACTIVE_STATUSES.includes(d.status as DeliveryStatus)) {
      return null;
    }
    if (party.author === 'COURIER' && d.courierId !== party.userId) return null;
    return {
      deliveryId: d.id,
      orderId: d.orderId,
      marketId: d.marketId,
      assignmentId: d.assignmentId,
      courierId: d.courierId,
    };
  }

  private rules(marketId: string, db: TransactionClient) {
    return this.policies.require('delivery.contact', { marketId }, db);
  }

  private unread(assignmentId: string, author: MessageAuthor): Promise<number> {
    return this.prisma.deliveryMessage.count({
      where: { assignmentId, author, seenAt: null, erasedAt: null },
    });
  }
}

const subject = (party: ChatParty) =>
  party.author === 'CUSTOMER'
    ? `orders/${party.orderId}`
    : `courier/deliveries/${party.deliveryId}`;
