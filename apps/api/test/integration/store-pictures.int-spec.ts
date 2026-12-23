import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { runFileRemovals } from '../helpers/file-removal.js';
import { type Auth, CRATER, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { offerStoreTypes } from '../helpers/store-types.js';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const segment = (marker: number, body: number[]) => {
  const length = body.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...body];
};

/** A small JPEG whose EXIF holds a location note and a non-default orientation. */
function photo(width = 640, height = 480): Uint8Array {
  const exif = [
    ...ascii('Exif'),
    0,
    0,
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0x00,
    0x00,
    0x00,
    0x08,
    0x00,
    0x01,
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x06,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    ...ascii('GPS 12.78N 45.03E home'),
  ];
  return Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xe1, exif),
    ...segment(0xdb, [0, ...new Array<number>(64).fill(1)]),
    ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    0x12,
    0x34,
    0xff,
    0xd9,
  ]);
}

/**
 * Branch logo and cover (T-MERCHANT-008) on the real API, PostgreSQL and SeaweedFS: the same
 * checked upload as product pictures, set by owners and managers, taken down by staff with a
 * reason, shown to every customer in a fixed number of queries.
 */
describe('Store logo and cover (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string };
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let other: { merchantId: string; storeId: string; owner: Auth };
  const http = () => world.http();
  type Purpose = 'STORE_LOGO' | 'STORE_COVER' | 'PRODUCT_IMAGE';

  async function upload(auth: Auth, purpose: Purpose, bytes = photo(), expectStatus = 200) {
    const ticket = (
      await http()
        .post('/api/v1/files/uploads')
        .set(auth)
        .send({ purpose, contentType: 'image/jpeg', sizeBytes: bytes.byteLength })
        .expect(201)
    ).body.data as { fileId: string; uploadUrl: string; headers: Record<string, string> };
    const put = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      body: bytes,
      headers: ticket.headers,
    });
    expect(put.status).toBe(200);
    const done = await http()
      .post(`/api/v1/files/${ticket.fileId}/complete`)
      .set(auth)
      .send({})
      .expect(expectStatus);
    return { fileId: ticket.fileId, body: done.body };
  }

  const patch = (auth: Auth, storeId: string, body: Record<string, unknown>) =>
    http().patch(`/api/v1/merchant/stores/${storeId}`).set(auth).send(body);
  const takeDown = (auth: Auth, storeId: string, slot: string, body: Record<string, unknown>) =>
    http().post(`/api/v1/admin/stores/${storeId}/pictures/${slot}/removal`).set(auth).send(body);
  const publicStore = async (storeId: string) =>
    (await http().get(`/api/v1/stores/${storeId}`).expect(200)).body.data as {
      logoUrl: string | null;
      coverUrl: string | null;
      addressText: string;
    };
  const near = async (query: object = {}) =>
    (
      await http()
        .get('/api/v1/stores')
        .query({ lat: CRATER.lat, lng: CRATER.lng, marketId: geo.marketId, ...query })
        .expect(200)
    ).body.data as { id: string; logoUrl: string | null; coverUrl: string | null }[];

  async function member(role: 'MANAGER' | 'STAFF'): Promise<Auth> {
    const email = `${role.toLowerCase()}-${rand()}@example.test`;
    const inv = await http()
      .post(`/api/v1/admin/merchants/${shop.merchantId}/invitations`)
      .set(ops)
      .send({ email, role, allBranches: true })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: inv.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    return { Authorization: `Bearer ${login.body.data.accessToken as string}` };
  }

  /** Every statement Prisma sends goes through the driver's query method. */
  async function statements(work: () => Promise<unknown>) {
    const client = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const original = client.query;
    let queries = 0;
    client.query = function (this: unknown, ...args) {
      queries += 1;
      return original.apply(this, args);
    };
    try {
      await work();
      return queries;
    } finally {
      client.query = original;
    }
  }

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(PrismaService);
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    await setupStorage(app.get<AppEnv>(APP_ENV));
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
    other = await world.merchantWithStore(ops, geo);
  });

  afterAll(async () => {
    await app.close();
  });

  it('a branch starts without pictures', async () => {
    expect(await publicStore(shop.storeId)).toMatchObject({ logoUrl: null, coverUrl: null });
  });

  it('the owner sets both; they are stored without location and shown to customers', async () => {
    const logo = await upload(shop.owner, 'STORE_LOGO');
    const cover = await upload(shop.owner, 'STORE_COVER', photo(1600, 600));
    const res = await patch(shop.owner, shop.storeId, {
      logoFileId: logo.fileId,
      coverFileId: cover.fileId,
    }).expect(200);
    const logoUrl = (logo.body.data as { url: string }).url;
    const coverUrl = (cover.body.data as { url: string }).url;
    expect(res.body.data).toMatchObject({
      logoFileId: logo.fileId,
      logoUrl,
      coverFileId: cover.fileId,
      coverUrl,
    });
    for (const url of [logoUrl, coverUrl]) {
      const stored = Buffer.from(await (await fetch(url)).arrayBuffer());
      expect(stored.includes(Buffer.from('GPS'))).toBe(false);
      expect(stored.includes(Buffer.from('JFIF'))).toBe(true);
    }
    expect(await publicStore(shop.storeId)).toMatchObject({ logoUrl, coverUrl });
    for (const query of [{}, { limit: 50 }]) {
      const card = (await near(query)).find((s) => s.id === shop.storeId);
      expect(card).toMatchObject({ logoUrl, coverUrl });
    }
  });

  it('a manager replaces and removes; staff members cannot', async () => {
    const manager = await member('MANAGER');
    const staffMember = await member('STAFF');
    const before = await publicStore(shop.storeId);
    const next = await upload(manager, 'STORE_LOGO');
    await patch(staffMember, shop.storeId, { logoFileId: null }).expect(403);
    await patch(manager, shop.storeId, { logoFileId: next.fileId }).expect(200);
    const after = await publicStore(shop.storeId);
    expect(after.logoUrl).toBe((next.body.data as { url: string }).url);
    expect(after.logoUrl).not.toBe(before.logoUrl);
    expect(after.coverUrl).toBe(before.coverUrl);
    await patch(manager, shop.storeId, { coverFileId: null }).expect(200);
    expect((await publicStore(shop.storeId)).coverUrl).toBeNull();
  });

  it("refuses another member's or merchant's upload, the wrong purpose and another branch", async () => {
    const theirs = await upload(other.owner, 'STORE_LOGO');
    const product = await upload(shop.owner, 'PRODUCT_IMAGE');
    const cover = await upload(shop.owner, 'STORE_COVER');
    for (const fileId of [theirs.fileId, product.fileId, cover.fileId]) {
      const res = await patch(shop.owner, shop.storeId, { logoFileId: fileId }).expect(400);
      expect(res.body.error.code).toBe('IMAGE_NOT_USABLE');
    }
    await patch(other.owner, shop.storeId, { logoFileId: theirs.fileId }).expect(404);
    await patch(shop.owner, shop.storeId, { logoFileId: 'not-an-id' }).expect(400);
  });

  it('holds the size limit of each purpose', async () => {
    const wide = await upload(shop.owner, 'STORE_LOGO', photo(3000, 100), 422);
    expect(wide.body.error.details[0].issue).toMatch(/2048/);
    await upload(shop.owner, 'STORE_COVER', photo(3000, 1000));
    await http()
      .post('/api/v1/files/uploads')
      .set(shop.owner)
      .send({ purpose: 'STORE_LOGO', contentType: 'image/jpeg', sizeBytes: 2 * 1024 * 1024 + 1 })
      .expect(400);
    const customer = await world.customer();
    await http()
      .post('/api/v1/files/uploads')
      .set(customer.auth)
      .send({ purpose: 'STORE_LOGO', contentType: 'image/jpeg', sizeBytes: 100 })
      .expect(403);
  });

  it('a picture in use belongs to the branch: an uploader without the right keeps none', async () => {
    const manager = await member('MANAGER');
    const logo = await upload(manager, 'STORE_LOGO');
    await patch(manager, shop.storeId, { logoFileId: logo.fileId }).expect(200);
    await http().delete(`/api/v1/files/${logo.fileId}`).set(shop.owner).expect(404); // not theirs
    const me = await http().get('/api/v1/me').set(manager).expect(200);
    await db.merchantMember.updateMany({
      where: { userId: me.body.data.id as string },
      data: { role: 'STAFF' },
    });
    await http().delete(`/api/v1/files/${logo.fileId}`).set(manager).expect(404);
    expect((await publicStore(shop.storeId)).logoUrl).not.toBeNull();
  });

  it('staff take a picture down with a reason; it is deleted and audited', async () => {
    const logo = await upload(shop.owner, 'STORE_LOGO');
    const url = (logo.body.data as { url: string }).url;
    await patch(shop.owner, shop.storeId, { logoFileId: logo.fileId }).expect(200);
    const body = { fileId: logo.fileId, reason: 'Shows a phone number' };

    await takeDown(shop.owner, shop.storeId, 'logo', body).expect(403);
    await takeDown(await world.staff('SUPPORT'), shop.storeId, 'logo', body).expect(403);
    await takeDown(ops, shop.storeId, 'logo', { fileId: logo.fileId }).expect(400);
    await takeDown(ops, shop.storeId, 'banner', body).expect(400);
    const stale = await takeDown(ops, shop.storeId, 'logo', {
      ...body,
      fileId: '0190f0e2-1111-7000-8000-000000000001',
    }).expect(409);
    expect(stale.body.error.code).toBe('STORE_PICTURE_CHANGED');

    const done = await takeDown(ops, shop.storeId, 'logo', body).expect(200);
    expect(done.body.data).toMatchObject({ logoFileId: null, logoUrl: null });
    expect((await publicStore(shop.storeId)).logoUrl).toBeNull();
    await runFileRemovals(app, logo.fileId);
    expect((await fetch(url)).status).toBe(404);
    // Deleted: it cannot come back.
    const again = await patch(shop.owner, shop.storeId, { logoFileId: logo.fileId }).expect(400);
    expect(again.body.error.code).toBe('IMAGE_NOT_USABLE');
    const none = await takeDown(ops, shop.storeId, 'logo', body).expect(404);
    expect(none.body.error.code).toBe('STORE_PICTURE_NOT_FOUND');
    const entries = await db.auditLog.findMany({
      where: { action: 'merchant.store_picture_removed', resourceId: shop.storeId },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.metadata).toMatchObject({
      slot: 'logo',
      fileId: logo.fileId,
      reason: 'Shows a phone number',
    });
  });

  it('adds nothing about location for a type that hides the address', async () => {
    const home = await world.merchantWithStore(ops, geo);
    const kind = `T_${rand()}`;
    await db.storeType.create({
      data: {
        code: kind,
        name: 'Home cook',
        nameAr: 'طبخ منزلي',
        icon: 'home_kitchen',
        defaultInventoryMode: 'AVAILABILITY_ONLY',
        hidesAddress: true,
      },
    });
    await offerStoreTypes(app, ops, geo.marketId, [kind]);
    await db.store.update({ where: { id: home.storeId }, data: { kind } });
    const logo = await upload(home.owner, 'STORE_LOGO');
    await patch(home.owner, home.storeId, { logoFileId: logo.fileId }).expect(200);
    const shown = await publicStore(home.storeId);
    expect(shown.addressText).toBe('');
    const stored = Buffer.from(await (await fetch(shown.logoUrl!)).arrayBuffer());
    expect(stored.includes(Buffer.from('GPS'))).toBe(false);
    expect(stored.includes(Buffer.from('12.78N'))).toBe(false);
  });

  it('reads the pictures of a list in a fixed number of queries', async () => {
    const count = async () => [
      await statements(() => near()),
      await statements(() => near({ limit: 50 })),
    ];
    const withPictures = async () => {
      const branch = await world.merchantWithStore(ops, geo);
      const logo = await upload(branch.owner, 'STORE_LOGO');
      const cover = await upload(branch.owner, 'STORE_COVER');
      await patch(branch.owner, branch.storeId, {
        logoFileId: logo.fileId,
        coverFileId: cover.fileId,
      }).expect(200);
    };
    await withPictures();
    const few = await count();
    for (let i = 0; i < 3; i += 1) await withPictures();
    expect(await count()).toEqual(few);
  });
});
