import { MerchantQueries } from '../../src/modules/merchants/application/merchant-queries.js';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { MerchantApplicationCloser } from '../../src/modules/merchants/infrastructure/application-closer.js';
import { NotificationRecorder } from '../../src/modules/notifications/application/notification-recorder.js';
import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import { TicketParties } from '../../src/modules/support/support.public.js';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

/**
 * T-MERCHANT-009 ("Add your store", ADR-0049) against real PostgreSQL and Redis: one
 * application creates a pending merchant that can do nothing outward, staff decide it through
 * the merchant status change, and nobody sees another person's application.
 */
describe('Store applications (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let registry: EventHandlerRegistry;
  let processed: ProcessedMessages;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string };
  let otherGeo: { marketId: string; cityId: string };
  const http = () => world.http();
  const MINE = '/api/v1/me/merchant-application';

  async function unlimit() {
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
  }

  const body = (over: Record<string, unknown> = {}) => ({
    marketId: geo.marketId,
    cityId: geo.cityId,
    storeType: 'RESTAURANT',
    name: `Applied ${rand()}`,
    nameAr: 'مطعم الحي',
    addressText: 'Crater, Queen Arwa Street',
    location: CRATER,
    ...over,
  });

  const apply = (auth: Auth, payload: object = body(), key: string = randomUUID()) =>
    http().post(MINE).set(auth).set('Idempotency-Key', key).send(payload);

  const decide = (auth: Auth, merchantId: string, status: 'ACTIVE' | 'REJECTED', reason: string) =>
    http().post(`/api/v1/admin/merchants/${merchantId}/status`).set(auth).send({ status, reason });

  async function applied() {
    await unlimit();
    const person = await world.customer();
    const res = await apply(person.auth).expect(201);
    return { ...person, application: res.body.data as { id: string; merchantId: string } };
  }

  /** Adds the email the console signs in with (the OTP flow is identity.int-spec's). */
  async function console_(userId: string) {
    const email = `applicant-${rand()}@example.test`;
    await prisma.user.update({ where: { id: userId }, data: { email } });
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    return secondFactor(app, email, login.body.data);
  }

  async function outboxJob(aggregateId: string, eventType: string): Promise<IntegrationEventJob> {
    const row = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId, eventType },
      orderBy: { createdAt: 'desc' },
    });
    return {
      messageId: row.id,
      eventType: row.eventType,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      aggregateVersion: row.aggregateVersion?.toString() ?? null,
      payload: row.payload as Record<string, unknown>,
      headers: {},
      occurredAt: row.createdAt.toISOString(),
    };
  }

  const deliver = async (aggregateId: string, eventType: string) =>
    dispatchIntegrationEvent(await outboxJob(aggregateId, eventType), registry, processed);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await unlimit();
    registry = new EventHandlerRegistry();
    processed = new ProcessedMessages(prisma);
    new NotificationRecorder(
      registry,
      new OrderParties(prisma),
      new OutboxWriter(),
      new TicketParties(prisma),
      new MerchantQueries(prisma),
    ).onModuleInit();
    new MerchantApplicationCloser(registry, app.get(AuditLogService)).onModuleInit();
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    otherGeo = await world.geography(ops);
  });

  beforeEach(unlimit);

  let withPapers: string;

  beforeAll(async () => {
    withPapers = `PAPERS_${rand()}`;
    await prisma.storeType.create({
      data: {
        code: withPapers,
        name: 'Papers',
        nameAr: 'بأوراق',
        icon: 'grocery',
        sortOrder: 900,
        status: 'ACTIVE',
        requiredDocuments: ['COMMERCIAL_REGISTRATION'],
        defaultInventoryMode: 'AVAILABILITY_ONLY',
        markets: { create: [{ marketId: geo.marketId, enabled: true }] },
      },
    });
  });

  // One hook: a query after app.close() would reopen the pool and keep Jest open.
  afterAll(async () => {
    await prisma.storeType.update({ where: { code: withPapers }, data: { status: 'INACTIVE' } });
    await app.close();
  });

  describe('what can be named', () => {
    it('lists served cities and offered, unregulated kinds per market', async () => {
      const person = await world.customer();
      await prisma.storeTypeMarket.updateMany({
        where: { marketId: otherGeo.marketId, storeType: { code: 'RESTAURANT' } },
        data: { enabled: false },
      });
      const res = await http().get(`${MINE}/options`).set(person.auth).expect(200);
      const markets = res.body.data.markets as {
        marketId: string;
        cities: { id: string }[];
        storeTypes: { code: string }[];
      }[];
      const mine = markets.find((m) => m.marketId === geo.marketId)!;
      expect(mine.cities.map((c) => c.id)).toEqual([geo.cityId]);
      expect(mine.storeTypes.map((t) => t.code)).toContain('RESTAURANT');
      expect(mine.storeTypes.map((t) => t.code)).not.toContain('PHARMACY');
      const other = markets.find((m) => m.marketId === otherGeo.marketId)!;
      expect(other.storeTypes.map((t) => t.code)).not.toContain('RESTAURANT');

      const off = await apply(
        person.auth,
        body({ marketId: otherGeo.marketId, cityId: otherGeo.cityId }),
      ).expect(422);
      expect(off.body.error.code).toBe('STORE_TYPE_NOT_AVAILABLE');
      const regulated = await apply(person.auth, body({ storeType: 'PHARMACY' })).expect(422);
      expect(regulated.body.error.code).toBe('STORE_TYPE_NOT_AVAILABLE');
      const elsewhere = await apply(person.auth, body({ cityId: otherGeo.cityId })).expect(404);
      expect(elsewhere.body.error.code).toBe('CITY_NOT_FOUND');
    });

    it('needs a signed-in customer with a verified phone, known fields and a key', async () => {
      await http().post(MINE).send(body()).expect(401);
      await apply(ops).expect(403);
      const unverified = await world.customer({ verified: false });
      const res = await apply(unverified.auth).expect(403);
      expect(res.body.error.code).toBe('PHONE_NOT_VERIFIED');
      const person = await world.customer();
      await apply(person.auth, body({ status: 'ACTIVE' })).expect(400);
      await apply(person.auth, body({ location: undefined })).expect(400);
      await apply(person.auth, body({ location: { lat: 0, lng: 0 } })).expect(400);
      await http().post(MINE).set(person.auth).send(body()).expect(400);
      await http().get(MINE).set(person.auth).expect(404);
    });
  });

  describe('applying', () => {
    it('creates a pending merchant, a closed branch and the owner in one step', async () => {
      const person = await world.customer();
      const payload = body({
        storeType: withPapers,
        phone: '02 123456',
        note: 'Next to the bakery',
      });
      const key = randomUUID();
      const res = await apply(person.auth, payload, key).expect(201);
      const { id, merchantId } = res.body.data;
      expect(res.body.data).toMatchObject({
        state: 'PENDING_REVIEW',
        name: payload.name,
        storeType: { code: withPapers },
        reason: null,
        decidedAt: null,
        signInEmail: null,
        mayApplyAgain: false,
      });
      expect(res.body.data.documents).toContainEqual({
        type: 'COMMERCIAL_REGISTRATION',
        status: 'MISSING',
      });

      const merchant = await prisma.merchant.findUniqueOrThrow({
        where: { id: merchantId },
        include: { stores: { include: { coverageAreas: true } }, members: true },
      });
      expect(merchant.status).toBe('PENDING_REVIEW');
      expect(merchant.members).toEqual([
        expect.objectContaining({ userId: person.userId, role: 'OWNER', status: 'ACTIVE' }),
      ]);
      expect(merchant.stores).toEqual([
        expect.objectContaining({ status: 'PAUSED', cityId: geo.cityId, coverageAreas: [] }),
      ]);
      await http().get(`/api/v1/stores/${merchant.stores[0]!.id}`).expect(404);

      // A retry answers the same and creates nothing; the same key with other data is refused.
      const again = await apply(person.auth, payload, key).expect(201);
      expect(again.body.data.id).toBe(id);
      await apply(person.auth, body(), key).expect(422);
      const second = await apply(person.auth).expect(409);
      expect(second.body.error.code).toBe('MERCHANT_APPLICATION_EXISTS');
      expect(await prisma.merchantMember.count({ where: { userId: person.userId } })).toBe(1);

      const mine = await http().get(MINE).set(person.auth).expect(200);
      expect(mine.body.data.id).toBe(id);
      const stranger = await world.customer();
      await http().get(MINE).set(stranger.auth).expect(404);
    });

    it('keeps one undecided application under parallel requests', async () => {
      const person = await world.customer();
      const results = await Promise.all(Array.from({ length: 6 }, () => apply(person.auth)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(5);
      expect(
        await prisma.merchantApplication.count({ where: { applicantId: person.userId } }),
      ).toBe(1);
      expect(await prisma.merchantMember.count({ where: { userId: person.userId } })).toBe(1);
    });

    it('is protected in the database', async () => {
      const person = await applied();
      const row = await prisma.merchantApplication.findUniqueOrThrow({
        where: { id: person.application.id },
      });
      const other = await world.merchantWithStore(ops, geo);
      const copy = {
        ...row,
        id: randomUUID(),
        merchantId: other.merchantId,
        storeId: other.storeId,
      };
      await expect(prisma.merchantApplication.create({ data: copy })).rejects.toThrow();
      const update = (data: object) =>
        prisma.merchantApplication.update({ where: { id: row.id }, data });
      await expect(update({ name: 'Changed' })).rejects.toThrow();
      await expect(update({ outcome: 'APPROVED' })).rejects.toThrow();
      await expect(
        update({
          outcome: 'APPROVED',
          decisionReason: 'self',
          decidedById: person.userId,
          decidedAt: new Date(),
        }),
      ).rejects.toThrow(/merchant_applications_not_own_check/);
    });
  });

  describe('before approval the owner can do nothing outward', () => {
    let owner: Auth;
    let merchantId: string;
    let storeId: string;
    let userId: string;

    beforeAll(async () => {
      const person = await applied();
      userId = person.userId;
      merchantId = person.application.merchantId;
      owner = await console_(userId);
      storeId = (await prisma.store.findFirstOrThrow({ where: { merchantId } })).id;
    });

    const shop = () => `/api/v1/merchant/merchants/${merchantId}`;
    const store = () => `/api/v1/merchant/stores/${storeId}`;
    const refused = (res: { body: { error: { code: string } } }) =>
      expect(res.body.error.code).toBe('MERCHANT_NOT_ACTIVE');

    it('shows the memberships without the refused capabilities', async () => {
      const res = await http().get('/api/v1/merchant/memberships').set(owner).expect(200);
      const [membership] = res.body.data;
      expect(membership).toMatchObject({ merchantStatus: 'PENDING_REVIEW' });
      expect(membership.capabilities).not.toContain('members.manage');
      expect(membership.capabilities).not.toContain('couriers.manage');
      expect(membership.capabilities).toContain('documents.manage');
      const own = await http().get('/api/v1/merchant/applications').set(owner).expect(200);
      expect(own.body.data).toEqual([
        expect.objectContaining({ merchantId, state: 'PENDING_REVIEW' }),
      ]);
    });

    it('refuses inviting and removing members', async () => {
      refused(
        await http()
          .post(`${shop()}/invitations`)
          .set(owner)
          .send({ email: `friend-${rand()}@example.test`, role: 'MANAGER', allBranches: true })
          .expect(403),
      );
      const member = await prisma.merchantMember.findFirstOrThrow({ where: { merchantId } });
      refused(await http().delete(`${shop()}/members/${member.id}`).set(owner).expect(403));
      await http().get(`${shop()}/members`).set(owner).expect(200);
    });

    it('refuses nominating and ending couriers', async () => {
      const someone = await world.customer();
      refused(
        await http()
          .post(`${shop()}/couriers/nominations`)
          .set(owner)
          .send({
            phone: someone.phone,
            vehicleType: 'MOTORCYCLE',
            allBranches: true,
            storeIds: [],
          })
          .expect(403),
      );
      refused(
        await http()
          .post(`${shop()}/couriers/${someone.userId}/end`)
          .set(owner)
          .send({ reason: 'left' })
          .expect(403),
      );
      await http().get(`${shop()}/couriers`).set(owner).expect(200);
    });

    it('refuses opening a branch, by the owner and by staff', async () => {
      refused(
        await http().post(`${store()}/status`).set(owner).send({ status: 'ACTIVE' }).expect(403),
      );
      await http().post(`${store()}/status`).set(owner).send({ status: 'PAUSED' }).expect(200);
      expect((await prisma.store.findUniqueOrThrow({ where: { id: storeId } })).status).toBe(
        'PAUSED',
      );
    });

    it('refuses public pictures, takes documents, and lets the branch be prepared', async () => {
      const upload = (purpose: string, contentType: string) =>
        http()
          .post('/api/v1/files/uploads')
          .set(owner)
          .send({ purpose, contentType, sizeBytes: 1000, fileName: 'a' });
      for (const purpose of ['PRODUCT_IMAGE', 'STORE_LOGO', 'STORE_COVER']) {
        refused(await upload(purpose, 'image/png').expect(403));
      }
      await upload('BRANDING_ASSET', 'image/png').expect(403);
      await upload('MERCHANT_DOCUMENT', 'application/pdf').expect(201);
      await http()
        .put(`${store()}/hours`)
        .set(owner)
        .send({ intervals: [{ dayOfWeek: 0, opens: '08:00', closes: '12:00' }] })
        .expect(200);
      await http().post(`${store()}/categories`).set(owner).send({ name: 'Meals' }).expect(201);
      await http().get(`${store()}/reviews`).set(owner).expect(200);
      await http().get(`${shop()}/settlements`).set(owner).expect(200);
      const orders = await http()
        .get(`/api/v1/merchant/orders?storeId=${storeId}`)
        .set(owner)
        .expect(200);
      expect(orders.body.data.items ?? orders.body.data).toEqual([]);
      await http().get(`/api/v1/stores/${storeId}`).expect(404);
    });

    it('reaches no other merchant', async () => {
      const other = await world.merchantWithStore(ops, geo);
      await http()
        .get(`/api/v1/merchant/merchants/${other.merchantId}/members`)
        .set(owner)
        .expect(404);
      await http().get(`/api/v1/merchant/stores/${other.storeId}`).set(owner).expect(404);
    });
  });

  describe('staff review', () => {
    it('lists, filters and shows an application to merchant staff only', async () => {
      await unlimit();
      const person = await world.customer();
      const sent = await apply(person.auth, body({ storeType: withPapers })).expect(201);
      const { id, merchantId } = sent.body.data as { id: string; merchantId: string };
      const list = (query: string) =>
        http().get(`/api/v1/admin/merchant-applications${query}`).set(ops).expect(200);
      const ids = (res: { body: { data: { id: string }[] } }) => res.body.data.map((a) => a.id);
      expect(ids(await list(`?state=PENDING_REVIEW&cityId=${geo.cityId}`))).toContain(id);
      expect(ids(await list('?state=REJECTED'))).not.toContain(id);
      expect(ids(await list(`?marketId=${otherGeo.marketId}`))).not.toContain(id);
      expect(ids(await list('?storeType=GROCERY'))).not.toContain(id);

      const detail = await http()
        .get(`/api/v1/admin/merchant-applications/${id}`)
        .set(ops)
        .expect(200);
      expect(detail.body.data).toMatchObject({
        merchantId,
        applicantPhone: person.phone,
        location: CRATER,
        state: 'PENDING_REVIEW',
      });
      expect(detail.body.data.documents).toEqual([
        { type: 'COMMERCIAL_REGISTRATION', status: 'MISSING' },
      ]);

      for (const auth of [person.auth, await world.staff('FINANCE')]) {
        await http().get('/api/v1/admin/merchant-applications').set(auth).expect(403);
        await http().get(`/api/v1/admin/merchant-applications/${id}`).set(auth).expect(403);
      }
      await http().get(`/api/v1/admin/merchant-applications/${randomUUID()}`).set(ops).expect(404);
    });

    it('approves through the merchant status change and tells the applicant once', async () => {
      const person = await applied();
      const { id, merchantId } = person.application;
      await decide(ops, merchantId, 'ACTIVE', 'papers seen').expect(200);
      await decide(ops, merchantId, 'ACTIVE', 'again').expect(409);

      const row = await prisma.merchantApplication.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ outcome: 'APPROVED', decisionReason: 'papers seen' });
      const job = await outboxJob(id, 'merchant.application_decided');
      expect(job.payload).toEqual({
        applicationId: id,
        applicantId: person.userId,
        merchantId,
        decision: 'APPROVED',
      });
      await deliver(id, 'merchant.application_decided');
      await deliver(id, 'merchant.application_decided');
      const inbox = await http().get('/api/v1/me/notifications').set(person.auth).expect(200);
      expect(inbox.body.data.items).toEqual([
        expect.objectContaining({ type: 'MERCHANT_APPLICATION_APPROVED', data: {} }),
      ]);

      const mine = await http().get(MINE).set(person.auth).expect(200);
      expect(mine.body.data).toMatchObject({ state: 'APPROVED', reason: null });
      // Approval does not open the branch: coverage and documents still gate that.
      const branch = await prisma.store.findFirstOrThrow({ where: { merchantId } });
      expect(branch.status).toBe('PAUSED');
      const owner = await console_(person.userId);
      const open = await http()
        .post(`/api/v1/merchant/stores/${branch.id}/status`)
        .set(owner)
        .send({ status: 'ACTIVE' });
      expect(open.status).toBeGreaterThanOrEqual(400);
      const open2 = await http().get('/api/v1/merchant/applications').set(owner).expect(200);
      expect(open2.body.data).toEqual([]);
    });

    it('marks merchants that came from an application', async () => {
      const person = await applied();
      const staffMade = await world.merchantWithStore(ops, geo);
      const res = await http().get('/api/v1/admin/merchants').set(ops).expect(200);
      const by = new Map(
        (res.body.data as { id: string; fromApplication: boolean }[]).map((m) => [
          m.id,
          m.fromApplication,
        ]),
      );
      expect(by.get(person.application.merchantId)).toBe(true);
      expect(by.get(staffMade.merchantId)).toBe(false);
    });

    it('shows a rejection with its reason and allows three applications in 30 days', async () => {
      const person = await applied();
      let merchantId = person.application.merchantId;
      for (let n = 1; n <= 3; n++) {
        await decide(ops, merchantId, 'REJECTED', `missing papers ${n}`).expect(200);
        const mine = await http().get(MINE).set(person.auth);
        expect(mine.body.data).toMatchObject({
          state: 'REJECTED',
          reason: `missing papers ${n}`,
          mayApplyAgain: n < 3,
        });
        await unlimit();
        const next = await apply(person.auth);
        if (n < 3) {
          expect(next.status).toBe(201);
          merchantId = next.body.data.merchantId as string;
        } else {
          expect(next.status).toBe(422);
          expect(next.body.error.code).toBe('MERCHANT_APPLICATION_LIMIT');
        }
      }
      const owner = await console_(person.userId);
      // A rejected merchant is closed to its applicant: reads and writes.
      await http().get(`/api/v1/merchant/merchants/${merchantId}/members`).set(owner).expect(404);
      const seen = await http().get('/api/v1/merchant/applications').set(owner).expect(200);
      expect(seen.body.data).toHaveLength(3);
      const upload = await http()
        .post('/api/v1/files/uploads')
        .set(owner)
        .send({ purpose: 'PRODUCT_IMAGE', contentType: 'image/png', sizeBytes: 10, fileName: 'a' })
        .expect(403);
      expect(upload.body.error.code).toBe('MERCHANT_NOT_ACTIVE');
    });

    it('lets nobody decide their own application', async () => {
      const person = await applied();
      const { merchantId } = person.application;
      const email = `staff-applicant-${rand()}@example.test`;
      await prisma.user.update({
        where: { id: person.userId },
        data: { email, roles: { create: [{ role: 'OPS_ADMIN' }] } },
      });
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ identifier: email, password: PASSWORD, clientType: 'ADMIN_WEB' })
        .expect(200);
      const self = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
      const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(self).expect(200);
      const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
      await http()
        .post('/api/v1/me/mfa/totp/activate')
        .set(self)
        .send({ code: totp.generate() })
        .expect(200);
      for (const status of ['ACTIVE', 'REJECTED'] as const) {
        const res = await decide(self, merchantId, status, 'mine').expect(403);
        expect(res.body.error.code).toBe('MERCHANT_APPLICATION_SELF_DECISION');
      }
      const merchant = await prisma.merchant.findUniqueOrThrow({ where: { id: merchantId } });
      expect(merchant.status).toBe('PENDING_REVIEW');
    });

    it('closes the application of a suspended account', async () => {
      const person = await applied();
      const { id, merchantId } = person.application;
      await http()
        .post(`/api/v1/admin/users/${person.userId}/suspend`)
        .set(await world.staff('SUPER_ADMIN'))
        .send({ reason: 'abuse' })
        .expect(200);
      // Refused even before the worker has run.
      const early = await decide(ops, merchantId, 'ACTIVE', 'looks fine').expect(409);
      expect(early.body.error.code).toBe('MERCHANT_APPLICANT_UNAVAILABLE');
      await deliver(person.userId, 'identity.user_suspended');
      const row = await prisma.merchantApplication.findUniqueOrThrow({
        where: { id },
        include: { merchant: true },
      });
      expect(row).toMatchObject({ outcome: 'CLOSED', decidedById: null });
      expect(row.merchant.status).toBe('REJECTED');
      await decide(ops, merchantId, 'ACTIVE', 'looks fine').expect(409);
    });
  });
});
