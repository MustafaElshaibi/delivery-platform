import { MerchantQueries } from '../../src/modules/merchants/application/merchant-queries.js';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PolicyResolver } from '../../src/modules/configuration/configuration.public.js';
import { NotificationRecorder } from '../../src/modules/notifications/application/notification-recorder.js';
import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import { TicketClosing } from '../../src/modules/support/application/ticket-closing.service.js';
import { TicketRecords } from '../../src/modules/support/application/ticket-records.js';
import { TicketParties } from '../../src/modules/support/support.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

/**
 * T-SUPPORT-001 against the real API and PostgreSQL: the requester and staff sides, what never
 * reaches a requester, who may link which order, the state machine under concurrency, the
 * closing job with two workers, append-only records and the notifications.
 */
const STAFF_NAME = 'Zainab Staffmember';

describe('Support tickets (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let registry: EventHandlerRegistry;
  let processed: ProcessedMessages;
  let ops: Auth;
  let support: Auth;
  let supportId: string;
  let finance: Auth;
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;

  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  const post = (auth: Auth, path: string, body: object, idempotencyKey = key()) =>
    http().post(`/api/v1${path}`).set(auth).set('Idempotency-Key', idempotencyKey).send(body);
  const get = (auth: Auth, path: string) => http().get(`/api/v1${path}`).set(auth);

  const newTicket = (extra: object = {}) => ({
    category: 'OTHER',
    subject: 'Something is wrong',
    body: 'Please look at it',
    ...extra,
  });

  const open = async (auth: Auth, extra: object = {}) =>
    (await post(auth, '/support/tickets', newTicket(extra)).expect(201)).body.data as {
      id: string;
      number: string;
      status: string;
    };

  const desk = async (id: string, auth = support) =>
    (await get(auth, `/admin/support/tickets/${id}`).expect(200)).body.data;

  const move = async (id: string, status: string, extra: object = {}) => {
    const { version } = await desk(id);
    return post(support, `/admin/support/tickets/${id}/status`, {
      status,
      expectedVersion: version,
      ...extra,
    });
  };
  const resolve = async (id: string) =>
    (await move(id, 'RESOLVED', { resolutionNote: 'Handled by the team' })).body.data;

  const say = (id: string, body: string, visibility: 'PUBLIC' | 'INTERNAL') =>
    post(support, `/admin/support/tickets/${id}/messages`, { body, visibility });

  const backdate = (id: string, days: number) =>
    prisma.supportTicket.update({
      where: { id },
      data: { resolvedAt: new Date(Date.now() - days * 86_400_000) },
    });

  async function outboxJobs(ticketId: string): Promise<IntegrationEventJob[]> {
    const rows = await prisma.outboxMessage.findMany({
      where: { aggregateType: 'support_ticket', aggregateId: ticketId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      messageId: row.id,
      eventType: row.eventType,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      aggregateVersion: row.aggregateVersion?.toString() ?? null,
      payload: row.payload as Record<string, unknown>,
      headers: {},
      occurredAt: row.createdAt.toISOString(),
    }));
  }

  /** Delivers every outbox event of a ticket to the notification handlers, as the worker would. */
  async function deliver(ticketId: string) {
    for (const job of await outboxJobs(ticketId)) {
      await dispatchIntegrationEvent(job, registry, processed);
    }
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    registry = new EventHandlerRegistry();
    processed = new ProcessedMessages(prisma);
    new NotificationRecorder(
      registry,
      new OrderParties(prisma),
      new OutboxWriter(),
      new TicketParties(prisma),
      new MerchantQueries(prisma),
    ).onModuleInit();
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
    supportId = (await get(support, '/me').expect(200)).body.data.id;
    await prisma.user.update({ where: { id: supportId }, data: { displayName: STAFF_NAME } });
    finance = await world.staff('FINANCE');
    priced = await orders.pricedShop(ops);
  }, 180_000);

  afterAll(async () => {
    await app.close();
  });

  describe('a conversation from both sides', () => {
    let customer: Awaited<ReturnType<typeof world.customer>>;
    let orderId: string;
    let ticket: { id: string; number: string; status: string };
    const NOTE = 'internal-note-nobody-outside-sees';
    const BODY = 'My food never arrived, secret-body-text';
    const REPLY = 'We are checking with the courier, secret-reply-text';

    beforeAll(async () => {
      customer = await world.customer();
      orderId = (await orders.placeOrder(priced.shop, priced.productId, { customer })).orderId;
      ticket = await open(customer.auth, {
        category: 'ORDER',
        subject: 'Order not received',
        body: BODY,
        orderId,
      });
    });

    it('the requester opens it, staff see it with the order and its market', async () => {
      expect(ticket.status).toBe('OPEN');
      expect(Number(ticket.number)).toBeGreaterThan(0);
      const seen = await desk(ticket.id);
      expect(seen).toMatchObject({
        orderId,
        marketId: priced.geo.marketId,
        requesterId: customer.userId,
        requesterApp: 'CUSTOMER_APP',
        requesterName: 'Customer',
        priority: 'NORMAL',
        status: 'OPEN',
      });
      expect(seen.messages).toHaveLength(1);
      // A display name only: no contact details anywhere in the staff view.
      expect(JSON.stringify(seen)).not.toContain(customer.phone);
    });

    it('a note stays internal and shows nothing to the requester', async () => {
      const before = (await get(customer.auth, `/support/tickets/${ticket.id}`).expect(200)).body
        .data;
      const versionBefore = (await desk(ticket.id)).version;
      await say(ticket.id, NOTE, 'INTERNAL').expect(201);
      const after = (await get(customer.auth, `/support/tickets/${ticket.id}`).expect(200)).body
        .data;
      expect(after).toEqual(before);
      expect((await desk(ticket.id)).version).toBe(versionBefore);
      const seen = await desk(ticket.id);
      expect(seen.messages.map((m: { visibility: string }) => m.visibility)).toEqual([
        'PUBLIC',
        'INTERNAL',
      ]);
      expect(await outboxJobs(ticket.id)).toEqual([]);
    });

    it('a public reply reaches the requester without any staff name or id, and notifies once', async () => {
      await post(support, `/admin/support/tickets/${ticket.id}/assign`, {
        assigneeId: supportId,
        expectedVersion: (await desk(ticket.id)).version,
      }).expect(200);
      await say(ticket.id, REPLY, 'PUBLIC').expect(201);

      const own = await get(customer.auth, `/support/tickets/${ticket.id}`).expect(200);
      expect(own.body.data.messages.map((m: { author: string }) => m.author)).toEqual([
        'YOU',
        'SUPPORT',
      ]);
      expect(Object.keys(own.body.data).sort()).toEqual(
        [
          'canReply',
          'category',
          'createdAt',
          'id',
          'lastMessageAt',
          'messages',
          'number',
          'orderId',
          'orderNumber',
          'resolvedAt',
          'status',
          'subject',
        ].sort(),
      );
      const listed = await get(customer.auth, '/support/tickets').expect(200);
      const text = JSON.stringify([own.body.data, listed.body.data]);
      expect(text).not.toContain(NOTE);
      expect(text).not.toContain(supportId);
      expect(text).not.toContain(STAFF_NAME);
      expect(text).not.toContain('assignee');

      await deliver(ticket.id);
      await deliver(ticket.id); // redelivery
      const notifications = await prisma.notification.findMany({
        where: { userId: customer.userId, type: 'SUPPORT_TICKET_REPLIED' },
      });
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        app: 'CUSTOMER_APP',
        data: { ticketId: ticket.id, ticketNumber: ticket.number },
      });
      const [job] = await outboxJobs(ticket.id);
      expect(job?.payload).toEqual({ ticketId: ticket.id, ticketNumber: ticket.number });
    });

    it('waiting, then a reply, then resolved; a reply inside the window reopens it', async () => {
      await (
        await move(ticket.id, 'WAITING_REQUESTER')
      ).body;
      const answered = await post(customer.auth, `/support/tickets/${ticket.id}/messages`, {
        body: 'Here is the detail you asked for',
      }).expect(201);
      expect(answered.body.data.status).toBe('IN_PROGRESS');

      const resolved = await resolve(ticket.id);
      expect(resolved).toMatchObject({
        status: 'RESOLVED',
        resolutionNote: 'Handled by the team',
        nextStatuses: ['OPEN', 'CLOSED'],
      });
      const own = await get(customer.auth, `/support/tickets/${ticket.id}`).expect(200);
      expect(own.body.data.canReply).toBe(true);
      expect(JSON.stringify(own.body.data)).not.toContain('Handled by the team');

      await deliver(ticket.id);
      expect(
        await prisma.notification.count({
          where: { userId: customer.userId, type: 'SUPPORT_TICKET_RESOLVED' },
        }),
      ).toBe(1);

      const reopened = await post(customer.auth, `/support/tickets/${ticket.id}/messages`, {
        body: 'It is still not right',
      }).expect(201);
      expect(reopened.body.data).toMatchObject({ status: 'OPEN', resolvedAt: null });
      const seen = await desk(ticket.id);
      expect(seen.resolutionNote).toBeNull();
      expect(
        seen.events
          .filter((e: { kind: string }) => e.kind === 'STATUS')
          .map((e: { to: string; actorType: string }) => `${e.actorType}:${e.to}`),
      ).toEqual([
        'REQUESTER:OPEN',
        'STAFF:WAITING_REQUESTER',
        'REQUESTER:IN_PROGRESS',
        'STAFF:RESOLVED',
        'REQUESTER:OPEN',
      ]);
    });

    it('audit rows record the changes and never a message, note or subject', async () => {
      const rows = await prisma.auditLog.findMany({
        where: { resourceType: 'support_ticket', resourceId: ticket.id },
      });
      expect(rows.map((r) => r.action)).toEqual(
        expect.arrayContaining([
          'support.ticket_opened',
          'support.ticket_assigned',
          'support.ticket_status_changed',
        ]),
      );
      const stored = JSON.stringify([
        rows.map((r) => r.metadata),
        (await outboxJobs(ticket.id)).map((j) => j.payload),
        await prisma.notification.findMany({
          where: { userId: customer.userId },
          select: { data: true },
        }),
      ]);
      for (const secret of [NOTE, 'secret-body-text', 'secret-reply-text', 'Order not received']) {
        expect(stored).not.toContain(secret);
      }
    });

    it('a ticket changes nothing on its order', async () => {
      const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(order).toMatchObject({ status: 'PLACED', version: 0 });
    });
  });

  describe('whose order, whose ticket', () => {
    let customerA: Awaited<ReturnType<typeof world.customer>>;
    let orderId: string;

    beforeAll(async () => {
      customerA = await world.customer();
      orderId = (await orders.placeOrder(priced.shop, priced.productId, { customer: customerA }))
        .orderId;
    });

    const refused = async (auth: Auth, id: string) => {
      const res = await post(auth, '/support/tickets', newTicket({ orderId: id }));
      return [res.status, res.body.error?.code];
    };
    const NOT_FOUND = [404, 'ORDER_NOT_FOUND'];

    it("another customer's order answers like a missing one", async () => {
      const b = await world.customer();
      expect(await refused(b.auth, orderId)).toEqual(NOT_FOUND);
      expect(await refused(b.auth, randomUUID())).toEqual(NOT_FOUND);
      await open(customerA.auth, { orderId });
    });

    it('a merchant member reaches only orders of branches in their scope', async () => {
      await open(priced.shop.owner, { category: 'MERCHANT', orderId });
      const other = await world.merchantWithStore(ops, priced.geo);
      expect(await refused(other.owner, orderId)).toEqual(NOT_FOUND);

      const second = (
        await http()
          .post(`/api/v1/admin/merchants/${priced.shop.merchantId}/stores`)
          .set(ops)
          .send({
            name: `Second ${rand()}`,
            kind: 'RESTAURANT',
            cityId: priced.geo.cityId,
            addressText: 'Crater, second branch',
            location: CRATER,
            deliveryMode: 'PLATFORM_ONLY',
            prepTimeMinutes: 15,
          })
          .expect(201)
      ).body.data.id as string;
      const staffOf = async (storeId: string) => {
        const email = `clerk-${rand()}@example.test`;
        const invite = await http()
          .post(`/api/v1/admin/merchants/${priced.shop.merchantId}/invitations`)
          .set(ops)
          .send({ email, role: 'STAFF', storeIds: [storeId] })
          .expect(201);
        await http()
          .post('/api/v1/merchant-invitations/accept')
          .send({ token: invite.body.data.token, password: PASSWORD, displayName: 'Clerk' })
          .expect(200);
        const login = await http()
          .post('/api/v1/auth/login')
          .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
          .expect(200);
        return await secondFactor(app, email, login.body.data);
      };
      expect(await refused(await staffOf(second), orderId)).toEqual(NOT_FOUND);
      await open(await staffOf(priced.shop.storeId), { orderId });
    });

    it('a courier reaches only orders they were assigned to', async () => {
      const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
      const courier = await world.courier(ops, priced.geo.cityId, {
        online: true,
        location: near,
      });
      await orders.merchant(priced.shop.owner, orderId, 'accept').expect(200);
      const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
      // Offered is not assigned.
      await app.get(DispatchService).startDue(delivery.id);
      const bystander = await world.courier(ops, priced.geo.cityId);
      expect(await refused(bystander.auth, orderId)).toEqual(NOT_FOUND);

      const offer = await prisma.deliveryOffer.findFirst({
        where: { deliveryId: delivery.id, status: 'PENDING' },
      });
      if (offer && offer.courierId === courier.userId) {
        await post(courier.auth, `/courier/offers/${offer.id}/accept`, {}).expect(200);
      } else {
        // Another suite's online courier got the offer: Operations assigns ours.
        await post(ops, `/admin/deliveries/${delivery.id}/assign`, {
          courierId: courier.userId,
          reason: 'support test assignment',
        }).expect(200);
      }
      await open(courier.auth, { category: 'DELIVERY', orderId });
    });

    it('a ticket belongs to the account and the application it was opened from', async () => {
      const both = await world.courier(ops, priced.geo.cityId);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ identifier: both.phone, password: PASSWORD, clientType: 'CUSTOMER_APP' })
        .expect(200);
      const asCustomer = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
      const ticket = await open(asCustomer);
      expect((await get(asCustomer, '/support/tickets').expect(200)).body.data.items).toHaveLength(
        1,
      );
      expect((await get(both.auth, '/support/tickets').expect(200)).body.data.items).toEqual([]);
      const read = await get(both.auth, `/support/tickets/${ticket.id}`).expect(404);
      expect(read.body.error.code).toBe('SUPPORT_TICKET_NOT_FOUND');
      await post(both.auth, `/support/tickets/${ticket.id}/messages`, { body: 'x' }).expect(404);
    });

    it('another account never reads or answers a ticket', async () => {
      const ticket = await open(customerA.auth);
      const b = await world.customer();
      await get(b.auth, `/support/tickets/${ticket.id}`).expect(404);
      await post(b.auth, `/support/tickets/${ticket.id}/messages`, { body: 'mine now' }).expect(
        404,
      );
      await get(customerA.auth, `/support/tickets/${ticket.id}`).expect(200);
    });
  });

  describe('limits, retries and validation', () => {
    it('parallel requests cannot pass the open-ticket cap', async () => {
      const c = await world.customer();
      const results = await Promise.all(
        Array.from({ length: 9 }, () => post(c.auth, '/support/tickets', newTicket())),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 201, 201, 201, 201, 422, 422, 422, 422]);
      expect(results.find((r) => r.status === 422)?.body.error.code).toBe(
        'SUPPORT_TOO_MANY_OPEN_TICKETS',
      );
      expect(await prisma.supportTicket.count({ where: { requesterId: c.userId } })).toBe(5);

      // Resolving one frees a place.
      await resolve(results.find((r) => r.status === 201)!.body.data.id);
      await open(c.auth);
    });

    it('a retried create or reply happens once', async () => {
      const c = await world.customer();
      const createKey = key();
      const first = await post(c.auth, '/support/tickets', newTicket(), createKey).expect(201);
      const again = await post(c.auth, '/support/tickets', newTicket(), createKey).expect(201);
      expect(again.body.data).toEqual(first.body.data);
      expect(await prisma.supportTicket.count({ where: { requesterId: c.userId } })).toBe(1);
      const reused = await post(
        c.auth,
        '/support/tickets',
        newTicket({ body: 'another text' }),
        createKey,
      ).expect(422);
      expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

      const replyKey = key();
      const path = `/support/tickets/${first.body.data.id}/messages`;
      const [a, b] = await Promise.all([
        post(c.auth, path, { body: 'once' }, replyKey),
        post(c.auth, path, { body: 'once' }, replyKey),
      ]);
      expect([a.status, b.status]).toContain(201);
      await post(c.auth, path, { body: 'once' }, replyKey).expect(201);
      expect(
        await prisma.supportTicketMessage.count({ where: { ticketId: first.body.data.id } }),
      ).toBe(2);
    });

    it('refuses bad input', async () => {
      const c = await world.customer();
      for (const bad of [
        newTicket({ subject: '  a ' }),
        newTicket({ subject: 'x'.repeat(141) }),
        newTicket({ body: '   ' }),
        newTicket({ body: 'x'.repeat(4001) }),
        newTicket({ category: 'REFUND' }),
        newTicket({ priority: 'URGENT' }),
      ]) {
        const res = await post(c.auth, '/support/tickets', bad).expect(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
      await http().post('/api/v1/support/tickets').set(c.auth).send(newTicket()).expect(400);
    });

    it('staff open note-only tickets, or for an account that can use that application', async () => {
      const c = await world.customer();
      const other = await world.customer();
      const orderId = (await orders.placeOrder(priced.shop, priced.productId, { customer: c }))
        .orderId;
      const staffOpen = (extra: object) =>
        post(support, '/admin/support/tickets', newTicket(extra));

      const note = await staffOpen({ orderId }).expect(201);
      const seen = await desk(note.body.data.id);
      expect(seen).toMatchObject({ requesterId: null, orderId, openedById: supportId });
      expect(seen.messages[0]).toMatchObject({ visibility: 'INTERNAL', authorType: 'STAFF' });
      expect(seen.nextStatuses).not.toContain('WAITING_REQUESTER');
      expect((await say(note.body.data.id, 'hello', 'PUBLIC').expect(422)).body.error.code).toBe(
        'SUPPORT_NO_REQUESTER',
      );
      expect((await move(note.body.data.id, 'WAITING_REQUESTER')).status).toBe(422);

      expect((await staffOpen({ visibility: 'PUBLIC' }).expect(422)).body.error.code).toBe(
        'SUPPORT_NO_REQUESTER',
      );
      await staffOpen({ requesterId: c.userId }).expect(400);
      await staffOpen({ requesterId: c.userId, requesterApp: 'ADMIN_WEB' }).expect(400);
      expect(
        (await staffOpen({ requesterId: c.userId, requesterApp: 'COURIER_APP' }).expect(422)).body
          .error.code,
      ).toBe('SUPPORT_REQUESTER_NOT_ELIGIBLE');
      expect(
        (
          await staffOpen({
            requesterId: other.userId,
            requesterApp: 'CUSTOMER_APP',
            orderId,
          }).expect(422)
        ).body.error.code,
      ).toBe('SUPPORT_REQUESTER_NOT_ON_ORDER');
      expect((await staffOpen({ orderId: randomUUID() }).expect(404)).body.error.code).toBe(
        'ORDER_NOT_FOUND',
      );

      const forThem = await staffOpen({
        requesterId: c.userId,
        requesterApp: 'CUSTOMER_APP',
        orderId,
        visibility: 'PUBLIC',
        priority: 'HIGH',
      }).expect(201);
      await deliver(forThem.body.data.id);
      await get(c.auth, `/support/tickets/${forThem.body.data.id}`).expect(200);
      expect(
        await prisma.notification.count({
          where: { userId: c.userId, type: 'SUPPORT_TICKET_REPLIED' },
        }),
      ).toBe(1);
    });

    it('tickets are assigned only to active staff who manage them', async () => {
      const ticket = await open((await world.customer()).auth);
      const financeId = (await get(finance, '/me').expect(200)).body.data.id as string;
      const assign = async (assigneeId: string | null) =>
        post(support, `/admin/support/tickets/${ticket.id}/assign`, {
          assigneeId,
          expectedVersion: (await desk(ticket.id)).version,
        });
      for (const id of [financeId, randomUUID(), (await world.customer()).userId]) {
        const res = await assign(id);
        expect([res.status, res.body.error.code]).toEqual([422, 'SUPPORT_ASSIGNEE_NOT_ELIGIBLE']);
      }
      const gone = await world.staff('SUPPORT');
      const goneId = (await get(gone, '/me').expect(200)).body.data.id as string;
      await prisma.user.update({ where: { id: goneId }, data: { status: 'SUSPENDED' } });
      expect((await assign(goneId)).status).toBe(422);
      expect((await assign(supportId)).body.data.assigneeId).toBe(supportId);
      expect((await assign(null)).body.data.assigneeId).toBeNull();
    });

    it('Finance reads tickets and changes none', async () => {
      const ticket = await open((await world.customer()).auth);
      await desk(ticket.id, finance);
      await get(finance, '/admin/support/tickets').expect(200);
      const base = `/admin/support/tickets/${ticket.id}`;
      for (const [path, body] of [
        ['/admin/support/tickets', newTicket()],
        [`${base}/messages`, { body: 'x', visibility: 'INTERNAL' }],
        [`${base}/assign`, { assigneeId: null, expectedVersion: 0 }],
        [`${base}/priority`, { priority: 'LOW', expectedVersion: 0 }],
        [`${base}/status`, { status: 'IN_PROGRESS', expectedVersion: 0 }],
      ] as const) {
        await post(finance, path, body).expect(403);
      }
    });
  });

  describe('the desk', () => {
    it('one of two concurrent status changes wins', async () => {
      const ticket = await open((await world.customer()).auth);
      const { version } = await desk(ticket.id);
      const second = await world.staff('OPS_ADMIN');
      const results = await Promise.all([
        post(support, `/admin/support/tickets/${ticket.id}/status`, {
          status: 'IN_PROGRESS',
          expectedVersion: version,
        }),
        post(second, `/admin/support/tickets/${ticket.id}/status`, {
          status: 'RESOLVED',
          resolutionNote: 'Already handled',
          expectedVersion: version,
        }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)?.body.error.code).toBe('SUPPORT_TICKET_CHANGED');
      const events = await prisma.supportTicketEvent.count({
        where: { ticketId: ticket.id, kind: 'STATUS' },
      });
      expect(events).toBe(2); // opened and the winner
      const illegal = await move(ticket.id, 'CLOSED');
      if ((await desk(ticket.id)).status === 'IN_PROGRESS') {
        expect([illegal.status, illegal.body.error.code]).toEqual([
          409,
          'SUPPORT_TICKET_TRANSITION_NOT_ALLOWED',
        ]);
      }
    });

    it('filters, sorts the queue and pages without repeating', async () => {
      const c = await world.customer();
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) ids.push((await open(c.auth, { category: 'PAYMENT' })).id);
      const set = async (id: string, priority: string) =>
        post(support, `/admin/support/tickets/${id}/priority`, {
          priority,
          expectedVersion: (await desk(id)).version,
        }).expect(200);
      await set(ids[1]!, 'URGENT');
      await set(ids[3]!, 'LOW');

      const list = async (query: string) =>
        (await get(support, `/admin/support/tickets?requesterId=${c.userId}&${query}`).expect(200))
          .body.data as { items: { id: string; number: string }[]; nextCursor: string | null };
      const paged = async (query: string) => {
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const page: Awaited<ReturnType<typeof list>> = await list(
            `${query}&limit=1${cursor ? `&cursor=${cursor}` : ''}`,
          );
          seen.push(...page.items.map((t) => t.id));
          cursor = page.nextCursor;
        } while (cursor);
        return seen;
      };
      expect(await paged('sort=newest')).toEqual([...ids].reverse());
      // URGENT first, then NORMAL by the longest wait, LOW last.
      expect(await paged('sort=queue')).toEqual([ids[1], ids[0], ids[2], ids[3]]);
      expect((await list('priority=URGENT')).items.map((t) => t.id)).toEqual([ids[1]]);
      expect((await list('category=ORDER')).items).toEqual([]);
      expect((await list('status=OPEN&assignee=none')).items).toHaveLength(4);
      expect((await list('assignee=me')).items).toEqual([]);
      const first = (await list('sort=newest')).items[0]!;
      expect((await list(`number=${first.number}`)).items.map((t) => t.id)).toEqual([first.id]);
      await get(support, '/admin/support/tickets?sort=queue&cursor=garbage').expect(400);
      await get(support, '/admin/support/tickets?assignee=someone').expect(400);
    });
  });

  describe('the reopen window and closing', () => {
    it('a reply after the window is refused; the market can shorten it', async () => {
      const c = await world.customer();
      const ticket = await open(c.auth);
      await resolve(ticket.id);
      await backdate(ticket.id, 8);
      const own = await get(c.auth, `/support/tickets/${ticket.id}`).expect(200);
      expect(own.body.data.canReply).toBe(false);
      const late = await post(c.auth, `/support/tickets/${ticket.id}/messages`, {
        body: 'too late',
      }).expect(409);
      expect(late.body.error.code).toBe('SUPPORT_TICKET_REOPEN_EXPIRED');
      // Staff may still reopen it, with a reason.
      expect((await move(ticket.id, 'OPEN')).status).toBe(400);
      expect((await move(ticket.id, 'OPEN', { reason: 'they phoned' })).status).toBe(200);

      // A ticket about an order follows the order's market.
      const fresh = await orders.pricedShop(ops);
      await orders.setPolicy(ops, 'support.tickets', 'MARKET', fresh.geo.marketId, {
        maxOpenPerRequester: 1,
        reopenWindowDays: 1,
      });
      const d = await world.customer();
      const orderId = (await orders.placeOrder(fresh.shop, fresh.productId, { customer: d }))
        .orderId;
      const scoped = await open(d.auth, { orderId });
      const capped = await post(d.auth, '/support/tickets', newTicket({ orderId })).expect(422);
      expect(capped.body.error.code).toBe('SUPPORT_TOO_MANY_OPEN_TICKETS');
      await resolve(scoped.id);
      await backdate(scoped.id, 2);
      await post(d.auth, `/support/tickets/${scoped.id}/messages`, { body: 'late' }).expect(409);
    });

    it('two workers close each expired ticket exactly once; closed is final', async () => {
      const c = await world.customer();
      const due: string[] = [];
      for (let i = 0; i < 4; i++) {
        const ticket = await open(c.auth);
        await resolve(ticket.id);
        await backdate(ticket.id, 30);
        due.push(ticket.id);
      }
      const recent = await open(c.auth);
      await resolve(recent.id);

      const worker = () =>
        new TicketClosing(prisma, app.get(PolicyResolver), app.get(TicketRecords));
      await Promise.all([worker().closeExpired(1), worker().closeExpired(1)]);

      const after = await prisma.supportTicket.findMany({
        where: { id: { in: [...due, recent.id] } },
      });
      for (const t of after) {
        expect(t.status).toBe(t.id === recent.id ? 'RESOLVED' : 'CLOSED');
      }
      expect(
        await prisma.supportTicketEvent.count({
          where: { ticketId: { in: due }, toValue: 'CLOSED', actorType: 'SYSTEM' },
        }),
      ).toBe(due.length);
      expect(
        await prisma.auditLog.count({
          where: { resourceId: { in: due }, actorType: 'SYSTEM' },
        }),
      ).toBe(due.length);
      expect(await worker().closeExpired()).toBe(0);

      const id = due[0]!;
      const reply = await post(c.auth, `/support/tickets/${id}/messages`, { body: 'x' });
      expect([reply.status, reply.body.error.code]).toEqual([409, 'SUPPORT_TICKET_CLOSED']);
      expect((await say(id, 'x', 'PUBLIC').expect(409)).body.error.code).toBe(
        'SUPPORT_TICKET_CLOSED',
      );
      await say(id, 'follow-up note', 'INTERNAL').expect(201);
      expect((await move(id, 'OPEN', { reason: 'no' })).body.error.code).toBe(
        'SUPPORT_TICKET_CLOSED',
      );
    });
  });

  describe('the database', () => {
    let ticketId: string;

    beforeAll(async () => {
      ticketId = (await open((await world.customer()).auth)).id;
    });

    it('the runtime role cannot change or remove messages and history', async () => {
      for (const sql of [
        `UPDATE support_ticket_messages SET body = 'x' WHERE ticket_id = '${ticketId}'`,
        `DELETE FROM support_ticket_messages WHERE ticket_id = '${ticketId}'`,
        'TRUNCATE support_ticket_messages',
        `UPDATE support_ticket_events SET reason = 'x' WHERE ticket_id = '${ticketId}'`,
        `DELETE FROM support_ticket_events WHERE ticket_id = '${ticketId}'`,
        'TRUNCATE support_ticket_events',
        `DELETE FROM support_tickets WHERE id = '${ticketId}'`,
      ]) {
        await expect(prisma.$executeRawUnsafe(sql)).rejects.toThrow(/permission denied/);
      }
    });

    it('even the owner role is stopped by triggers, and the CHECKs hold', async () => {
      const owner = new pg.Client({
        connectionString: process.env.MIGRATION_DATABASE_URL,
      });
      await owner.connect();
      try {
        for (const sql of [
          `UPDATE support_ticket_messages SET body = 'x' WHERE ticket_id = '${ticketId}'`,
          `DELETE FROM support_ticket_events WHERE ticket_id = '${ticketId}'`,
        ]) {
          await expect(owner.query(sql)).rejects.toThrow(/append-only/);
        }
        await expect(
          owner.query(`DELETE FROM support_tickets WHERE id = '${ticketId}'`),
        ).rejects.toThrow(/never deleted/);
        await expect(
          owner.query(`UPDATE support_tickets SET order_id = NULL, subject = 'other'
                        WHERE id = '${ticketId}'`),
        ).rejects.toThrow(/never change/);
        await expect(
          owner.query(`UPDATE support_tickets SET status = 'RESOLVED' WHERE id = '${ticketId}'`),
        ).rejects.toThrow(/support_tickets_resolution_check/);
        await expect(
          owner.query(`INSERT INTO support_ticket_messages
                         (id, ticket_id, author_type, author_id, visibility, body)
                       SELECT gen_random_uuid(), id, 'REQUESTER', requester_id, 'INTERNAL', 'x'
                         FROM support_tickets WHERE id = '${ticketId}'`),
        ).rejects.toThrow(/support_ticket_messages_visibility_check/);
      } finally {
        await owner.end();
      }
    });
  });
});
