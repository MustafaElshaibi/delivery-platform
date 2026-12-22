import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-014 (D-009): incident evidence through private file storage, against real
 * PostgreSQL and object storage: who attaches and reads it, closed incidents, immutability.
 */
describe('Incident evidence (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let support: Auth;
  let finance: Auth;
  const http = () => world.http();
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const PDF = Buffer.from('%PDF-1.4\n% evidence\n%%EOF\n');

  /** A delivery that failed on the way, with its courier. */
  async function failed() {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: d.id, status: 'PENDING' },
    });
    const post = (path: string, body: object = {}) =>
      http()
        .post(`/api/v1/courier/${path}`)
        .set(courier.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send(body)
        .expect(200);
    await post(`offers/${offer.id}/accept`);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await post(`deliveries/${d.id}/${step}`);
    }
    await post(`deliveries/${d.id}/failed`, { cause: 'CUSTOMER_REFUSED' });
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: d.id },
    });
    return { ...priced, ...placed, courier, deliveryId: d.id, incidentId: incident.id };
  }

  async function upload(auth: Auth, purpose = 'INCIDENT_EVIDENCE'): Promise<string> {
    const ticket = await http()
      .post('/api/v1/files/uploads')
      .set(auth)
      .send({
        purpose,
        contentType: 'application/pdf',
        sizeBytes: PDF.length,
        fileName: 'door.pdf',
      })
      .expect(201);
    const { fileId, uploadUrl, headers } = ticket.body.data;
    const put = await fetch(uploadUrl, { method: 'PUT', headers, body: PDF });
    expect(put.status).toBe(200);
    await http().post(`/api/v1/files/${fileId}/complete`).set(auth).expect(200);
    return fileId;
  }

  const mine = (deliveryId: string) => `/api/v1/courier/deliveries/${deliveryId}/incident-evidence`;
  const staff = (incidentId: string) => `/api/v1/admin/delivery-incidents/${incidentId}/evidence`;
  const attach = (auth: Auth, url: string, fileId: string) =>
    http().post(url).set(auth).send({ fileId, note: 'The closed door' });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
    finance = await world.staff('FINANCE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('the courier attaches to their own open incident; only they and incident staff see it', async () => {
    const t = await failed();
    const other = await failed();
    const fileId = await upload(t.courier.auth);

    // Another courier, in another market: neither attach nor list, and no hint it exists.
    await attach(other.courier.auth, mine(t.deliveryId), await upload(other.courier.auth)).expect(
      404,
    );
    await http().get(mine(t.deliveryId)).set(other.courier.auth).expect(404);
    // Someone else's upload cannot be attached.
    await attach(t.courier.auth, mine(t.deliveryId), await upload(other.courier.auth)).expect(404);
    // Another purpose cannot be attached.
    await attach(
      t.courier.auth,
      mine(t.deliveryId),
      await upload(t.courier.auth, 'COURIER_DOCUMENT'),
    ).expect(404);

    const created = (await attach(t.courier.auth, mine(t.deliveryId), fileId).expect(201)).body
      .data;
    expect(created).toMatchObject({
      uploader: 'COURIER',
      contentType: 'application/pdf',
      fileName: 'door.pdf',
      note: 'The closed door',
    });
    // A repeated request attaches nothing more.
    await attach(t.courier.auth, mine(t.deliveryId), fileId).expect(201);
    expect((await http().get(mine(t.deliveryId)).set(t.courier.auth)).body.data).toHaveLength(1);

    // Merchant and customer see nothing; nor does the file route.
    for (const auth of [t.shop.owner, t.customer.auth]) {
      await http().get(staff(t.incidentId)).set(auth).expect(403);
      await http().get(mine(t.deliveryId)).set(auth).expect(403);
      await http().get(`/api/v1/files/${fileId}`).set(auth).expect(404);
    }
    await http().get(`/api/v1/files/${fileId}`).set(t.courier.auth).expect(404);
    await http().get(staff(t.incidentId)).set(t.courier.auth).expect(403);

    // Finance reads (compensation) but does not write; support does both.
    const listed = await http().get(staff(t.incidentId)).set(finance).expect(200);
    expect(listed.body.data).toHaveLength(1);
    await attach(finance, staff(t.incidentId), fileId).expect(403);
    const link = await http()
      .get(`${staff(t.incidentId)}/${created.id}/url`)
      .set(finance)
      .expect(200);
    const bytes = await fetch(link.body.data.url);
    expect(Buffer.from(await bytes.arrayBuffer()).equals(PDF)).toBe(true);
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.incident_evidence_viewed', resourceId: created.id },
      }),
    ).toBe(1);
    // Evidence is addressed through its own incident only.
    await http()
      .get(`${staff(other.incidentId)}/${created.id}/url`)
      .set(support)
      .expect(404);
  });

  it('a wrong file is superseded with a reason, never changed or deleted', async () => {
    const t = await failed();
    const first = (
      await attach(t.courier.auth, mine(t.deliveryId), await upload(t.courier.auth)).expect(201)
    ).body.data;
    const bySupport = (
      await attach(support, staff(t.incidentId), await upload(support)).expect(201)
    ).body.data;
    const supersede = (auth: Auth, base: string, id: string, reason = 'Wrong door') =>
      http().post(`${base}/${id}/supersede`).set(auth).send({ reason });

    // The courier cannot mark a staff file.
    await supersede(t.courier.auth, mine(t.deliveryId), bySupport.id).expect(404);
    await supersede(t.courier.auth, mine(t.deliveryId), first.id, 'x').expect(400);
    const race = await Promise.all([
      supersede(t.courier.auth, mine(t.deliveryId), first.id),
      supersede(support, staff(t.incidentId), first.id),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const all = (await http().get(staff(t.incidentId)).set(support).expect(200)).body.data;
    expect(all.map((e: { supersededAt: string | null }) => e.supersededAt !== null)).toEqual([
      true,
      false,
    ]);

    await expect(
      prisma.deliveryIncidentEvidence.update({
        where: { id: bySupport.id },
        data: { note: 'rewritten' },
      }),
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.deliveryIncidentEvidence.update({
        where: { id: first.id },
        data: { supersedeReason: 'another reason' },
      }),
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.deliveryIncidentEvidence.delete({ where: { id: first.id } }),
    ).rejects.toThrow();
    // The stored file cannot be removed by its uploader.
    await http()
      .delete(
        `/api/v1/files/${(await prisma.deliveryIncidentEvidence.findUniqueOrThrow({ where: { id: first.id } })).fileId}`,
      )
      .set(t.courier.auth)
      .expect(404);
  });

  it('once resolved, the courier can add nothing; staff still can', async () => {
    const t = await failed();
    const kept = (
      await attach(t.courier.auth, mine(t.deliveryId), await upload(t.courier.auth)).expect(201)
    ).body.data;
    const late = await upload(t.courier.auth);
    await http()
      .post(`/api/v1/admin/delivery-incidents/${t.incidentId}/resolve`)
      .set(support)
      .send({ resolution: 'DISPOSED', responsibleParty: 'CUSTOMER', note: 'Refused at the door' })
      .expect(200);
    const refused = await attach(t.courier.auth, mine(t.deliveryId), late);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'INCIDENT_ALREADY_RESOLVED']);
    const marked = await http()
      .post(`${mine(t.deliveryId)}/${kept.id}/supersede`)
      .set(t.courier.auth)
      .send({ reason: 'Wrong door' });
    expect([marked.status, marked.body.error.code]).toEqual([409, 'INCIDENT_ALREADY_RESOLVED']);
    await attach(support, staff(t.incidentId), await upload(support)).expect(201);
  });
});
