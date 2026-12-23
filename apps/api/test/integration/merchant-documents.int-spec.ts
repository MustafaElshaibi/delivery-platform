import type { INestApplication } from '@nestjs/common';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

const PDF = new TextEncoder().encode('%PDF-1.7\n% commercial registration\n%%EOF\n');

/**
 * T-MERCHANT-005 (D-022) against real PostgreSQL and the S3-compatible store: only the
 * merchant's owners and platform staff with merchants.manage reach its documents.
 */
describe('Merchant verification documents (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let finance: Auth;
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let other: { merchantId: string; storeId: string; owner: Auth };
  const http = () => world.http();

  const portal = (merchantId: string) => `/api/v1/merchant/merchants/${merchantId}/documents`;
  const admin = (merchantId: string) => `/api/v1/admin/merchants/${merchantId}/documents`;

  async function upload(auth: Auth) {
    const ticket = (
      await http()
        .post('/api/v1/files/uploads')
        .set(auth)
        .send({
          purpose: 'MERCHANT_DOCUMENT',
          contentType: 'application/pdf',
          sizeBytes: PDF.byteLength,
          fileName: 'registration.pdf',
        })
        .expect(201)
    ).body.data;
    expect(
      (await fetch(ticket.uploadUrl, { method: 'PUT', body: PDF, headers: ticket.headers })).status,
    ).toBe(200);
    const done = await http()
      .post(`/api/v1/files/${ticket.fileId as string}/complete`)
      .set(auth)
      .send({})
      .expect(200);
    // The uploader gets no URL from the file routes.
    expect(done.body.data).toMatchObject({ status: 'READY', isPublic: false, url: null });
    return ticket.fileId as string;
  }

  const add = (auth: Auth, path: string, fileId: string, type = 'COMMERCIAL_REGISTRATION') =>
    http().post(path).set(auth).send({ fileId, type });

  const review = (auth: Auth, merchantId: string, id: string, body: object) =>
    http()
      .post(`${admin(merchantId)}/${id}/review`)
      .set(auth)
      .send(body);

  /** A signed-in member: invited as OWNER, then given the role under test. */
  async function member(merchantId: string, role: 'OWNER' | 'MANAGER' | 'STAFF', storeId: string) {
    const email = `member-${rand()}@example.test`;
    const invited = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/invitations`)
      .set(ops)
      .send({ email, role: 'OWNER' })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: invited.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const row = await prisma.merchantMember.findFirstOrThrow({
      where: { merchantId, userId: user.id },
    });
    if (role !== 'OWNER') {
      await prisma.merchantMember.update({
        where: { id: row.id },
        data: { role, allBranches: false, stores: { create: [{ storeId }] } },
      });
    }
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    return {
      memberId: row.id,
      auth: await secondFactor(app, email, login.body.data),
    };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    await setupStorage(app.get<AppEnv>(APP_ENV));
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    const geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
    other = await world.merchantWithStore(ops, geo);
  });

  afterAll(async () => {
    await app.close();
  });

  it('an owner adds a document and downloads it; the generic file routes give nothing', async () => {
    const fileId = await upload(shop.owner);
    const doc = (await add(shop.owner, portal(shop.merchantId), fileId).expect(201)).body.data;
    expect(doc).toMatchObject({
      type: 'COMMERCIAL_REGISTRATION',
      status: 'SUBMITTED',
      fileName: 'registration.pdf',
      sizeBytes: PDF.byteLength,
    });
    const listed = await http().get(portal(shop.merchantId)).set(shop.owner).expect(200);
    expect(listed.body.data.map((d: { id: string }) => d.id)).toContain(doc.id);
    const link = (
      await http()
        .get(`${portal(shop.merchantId)}/${doc.id as string}/download`)
        .set(shop.owner)
        .expect(200)
    ).body.data;
    const got = await fetch(link.url);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PDF);
    expect((await fetch((link.url as string).split('?')[0]!)).status).toBe(403);

    await http().get(`/api/v1/files/${fileId}`).set(shop.owner).expect(404);
    await http().get(`/api/v1/files/${fileId}`).set(ops).expect(404);
    await http().delete(`/api/v1/files/${fileId}`).set(shop.owner).expect(404);
    expect(
      await prisma.auditLog.count({
        where: { action: 'merchant.document_added', resourceId: doc.id },
      }),
    ).toBe(1);
  });

  it('other merchants, managers, staff members and other platform roles get nothing', async () => {
    const fileId = await upload(shop.owner);
    const doc = (await add(shop.owner, portal(shop.merchantId), fileId).expect(201)).body.data;
    const url = `${portal(shop.merchantId)}/${doc.id as string}/download`;

    // Another merchant's owner: no existence leak, also through their own merchant's path.
    await http().get(portal(shop.merchantId)).set(other.owner).expect(404);
    await http().get(url).set(other.owner).expect(404);
    await http()
      .get(`${portal(other.merchantId)}/${doc.id as string}/download`)
      .set(other.owner)
      .expect(404);

    for (const role of ['MANAGER', 'STAFF'] as const) {
      const m = await member(shop.merchantId, role, shop.storeId);
      await http().get(portal(shop.merchantId)).set(m.auth).expect(403);
      await http().get(url).set(m.auth).expect(403);
      const own = await upload(m.auth);
      await add(m.auth, portal(shop.merchantId), own).expect(403);
    }

    // Finance lacks merchants.manage; the merchant owner cannot use the admin routes or review.
    await http().get(admin(shop.merchantId)).set(finance).expect(403);
    await http().get(admin(shop.merchantId)).set(shop.owner).expect(403);
    await review(shop.owner, shop.merchantId, doc.id, {
      decision: 'ACCEPTED',
      reason: 'looks fine',
    }).expect(403);
  });

  it('a removed owner keeps nothing, not even for the file they uploaded', async () => {
    const gone = await member(other.merchantId, 'OWNER', other.storeId);
    const fileId = await upload(gone.auth);
    const doc = (await add(gone.auth, portal(other.merchantId), fileId).expect(201)).body.data;
    await prisma.merchantMember.update({
      where: { id: gone.memberId },
      data: { status: 'REMOVED' },
    });
    await http()
      .get(`${portal(other.merchantId)}/${doc.id as string}/download`)
      .set(gone.auth)
      .expect(404);
    await http().get(`/api/v1/files/${fileId}`).set(gone.auth).expect(404);
  });

  it("only one's own finished merchant document upload can be added, once", async () => {
    const foreign = await upload(other.owner);
    const res = await add(shop.owner, portal(shop.merchantId), foreign).expect(422);
    expect(res.body.error.code).toBe('FILE_NOT_ATTACHABLE');
    const fileId = await upload(shop.owner);
    await add(shop.owner, portal(shop.merchantId), fileId, 'PASSPORT').expect(400);
    const both = await Promise.all([
      add(shop.owner, portal(shop.merchantId), fileId),
      add(shop.owner, portal(shop.merchantId), fileId),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.merchantDocument.count({ where: { fileId } })).toBe(1);
  });

  it('Operations adds, views (audited) and reviews once; the decision is final', async () => {
    const fileId = await upload(ops);
    const doc = (await add(ops, admin(shop.merchantId), fileId, 'TAX_CERTIFICATE').expect(201)).body
      .data;
    await http()
      .get(`${admin(shop.merchantId)}/${doc.id as string}/download`)
      .set(ops)
      .expect(200);
    expect(
      await prisma.auditLog.count({
        where: { action: 'merchant.document_viewed', resourceId: doc.id },
      }),
    ).toBe(1);
    await review(ops, shop.merchantId, doc.id, { decision: 'REJECTED' }).expect(400);
    await review(ops, other.merchantId, doc.id, { decision: 'ACCEPTED', reason: 'ok then' }).expect(
      404,
    );
    const both = await Promise.all([
      review(ops, shop.merchantId, doc.id, { decision: 'REJECTED', reason: 'unreadable scan' }),
      review(ops, shop.merchantId, doc.id, { decision: 'ACCEPTED', reason: 'looks right' }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'merchant.document_reviewed', resourceId: doc.id },
      }),
    ).toBe(1);
    // The database holds the same rules without the service.
    await expect(
      prisma.merchantDocument.update({
        where: { id: doc.id },
        data: { reviewReason: 'rewritten' },
      }),
    ).rejects.toThrow();
    await expect(prisma.merchantDocument.delete({ where: { id: doc.id } })).rejects.toThrow();
  });

  it('staff who are members of the merchant cannot review or withdraw its documents', async () => {
    const insider = await world.staff('OPS_ADMIN');
    const token = insider.Authorization.split('.')[1]!;
    const { sub } = JSON.parse(Buffer.from(token, 'base64url').toString()) as { sub: string };
    await prisma.merchantMember.create({
      data: { merchantId: shop.merchantId, userId: sub, role: 'OWNER', allBranches: true },
    });
    const fileId = await upload(shop.owner);
    const doc = (
      await add(shop.owner, portal(shop.merchantId), fileId, 'TAX_CERTIFICATE').expect(201)
    ).body.data;
    const decision = { decision: 'ACCEPTED', reason: 'looks right' };
    const own = await review(insider, shop.merchantId, doc.id, decision).expect(403);
    expect(own.body.error.code).toBe('MERCHANT_DOCUMENT_SELF_REVIEW');
    await review(ops, shop.merchantId, doc.id, decision).expect(200);
    const withdrawal = await http()
      .post(`${admin(shop.merchantId)}/${doc.id as string}/withdrawal`)
      .set(insider)
      .send({ reason: 'changed my mind' })
      .expect(403);
    expect(withdrawal.body.error.code).toBe('MERCHANT_DOCUMENT_SELF_REVIEW');
    expect(
      await prisma.merchantDocument.findUniqueOrThrow({ where: { id: doc.id } }),
    ).toMatchObject({ status: 'ACCEPTED' });
    // Their access to another merchant's documents is unchanged.
    const theirs = await upload(other.owner);
    const otherDoc = (await add(other.owner, portal(other.merchantId), theirs).expect(201)).body
      .data;
    await review(insider, other.merchantId, otherDoc.id, decision).expect(200);
  });
});
