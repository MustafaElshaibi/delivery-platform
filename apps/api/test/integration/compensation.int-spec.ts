import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/** T-DELIVERY-014 (D-007, D-009, D-017b): manual compensation with a four-eyes decision. */
describe('Compensation proposals (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let finance: Auth;
  let finance2: Auth;
  let support: Auth;
  let ops: Auth;
  let incidentId: string;
  const http = () => world.http();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    const orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    finance2 = await world.staff('FINANCE');
    support = await world.staff('SUPPORT');

    // A delivery that failed on the way, not yet resolved.
    const priced = await orders.pricedShop(ops);
    const location = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: d.id, status: 'PENDING' },
    });
    const courierPost = (path: string, body: object = {}) =>
      http()
        .post(`/api/v1/courier/${path}`)
        .set(courier.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send(body)
        .expect(200);
    await courierPost(`offers/${offer.id}/accept`);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await courierPost(`deliveries/${d.id}/${step}`);
    }
    await courierPost(`deliveries/${d.id}/failed`, { cause: 'INCORRECT_ADDRESS' });
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: d.id },
    });
    incidentId = incident.id;
  });

  afterAll(async () => {
    await app.close();
  });

  const propose = (auth: Auth, beneficiary: string, amountMinor = '5000') =>
    http()
      .post(`/api/v1/admin/delivery-incidents/${incidentId}/compensation-proposals`)
      .set(auth)
      .send({ beneficiary, amountMinor, reason: 'Trip made to a wrong address' });
  const decide = (auth: Auth, id: string, step: 'approve' | 'reject') =>
    http().post(`/api/v1/admin/compensation-proposals/${id}/${step}`).set(auth).send({});

  it('needs a resolved incident, a permission and a beneficiary who is not responsible', async () => {
    const early = await propose(finance, 'COURIER');
    expect([early.status, early.body.error.code]).toEqual([409, 'INCIDENT_NOT_RESOLVED']);
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incidentId}/resolve`)
      .set(support)
      .send({ resolution: 'DISPOSED', responsibleParty: 'MERCHANT', note: 'Wrong label' })
      .expect(200);
    await propose(support, 'COURIER').expect(403);
    await propose(ops, 'COURIER').expect(403);
    await propose(finance, 'COURIER', '0').expect(400);
    const responsible = await propose(finance, 'MERCHANT');
    expect([responsible.status, responsible.body.error.code]).toEqual([
      422,
      'BENEFICIARY_RESPONSIBLE',
    ]);
    expect(await prisma.compensationProposal.count({ where: { incidentId } })).toBe(0);
  });

  it('one live proposal; a different person decides; the decision is final', async () => {
    const both = await Promise.all([propose(finance, 'COURIER'), propose(finance, 'COURIER')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const first = both.find((r) => r.status === 201)!.body.data;
    expect(first).toMatchObject({ status: 'PROPOSED', amountMinor: '5000', decidedBy: null });

    const own = await decide(finance, first.id, 'approve');
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    await decide(support, first.id, 'approve').expect(403);
    await decide(finance2, first.id, 'reject').expect(200);
    const late = await decide(finance2, first.id, 'approve');
    expect([late.status, late.body.error.code]).toEqual([409, 'COMPENSATION_ALREADY_DECIDED']);

    const second = (await propose(finance, 'COURIER', '4000').expect(201)).body.data;
    const race = await Promise.all([
      decide(finance2, second.id, 'approve'),
      decide(finance2, second.id, 'approve'),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await propose(finance, 'COURIER')).body.error.code).toBe('COMPENSATION_EXISTS');

    const listed = await http()
      .get('/api/v1/admin/compensation-proposals?status=APPROVED')
      .set(support)
      .expect(200);
    expect(listed.body.data.map((p: { id: string }) => p.id)).toContain(second.id);
    const candidates = await http()
      .get('/api/v1/admin/compensation-candidates')
      .set(finance)
      .expect(200);
    expect(candidates.body.data).toContainEqual(
      expect.objectContaining({ incidentId, responsibleParty: 'MERCHANT', hasCourier: true }),
    );
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.compensation_approved', resourceId: second.id },
      }),
    ).toBe(1);
  });

  it('the database refuses self-approval, changes to a decision and deletion', async () => {
    const approved = await prisma.compensationProposal.findFirstOrThrow({
      where: { incidentId, status: 'APPROVED' },
    });
    await expect(
      prisma.compensationProposal.update({
        where: { id: approved.id },
        data: { decisionNote: 'changed later' },
      }),
    ).rejects.toThrow(/final/);
    await expect(
      prisma.compensationProposal.delete({ where: { id: approved.id } }),
    ).rejects.toThrow();
    const rejected = await prisma.compensationProposal.findFirstOrThrow({
      where: { incidentId, status: 'REJECTED' },
    });
    await expect(
      prisma.compensationProposal.create({
        data: { ...rejected, id: randomUUID(), decidedBy: rejected.proposedBy },
      }),
    ).rejects.toThrow(/review_check/);
  });
});
