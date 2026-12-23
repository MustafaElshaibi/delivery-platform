import type { INestApplication } from '@nestjs/common';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { FileRemovalRules } from '../../src/modules/files/files.public.js';
import type { Principal } from '../../src/modules/identity/identity.public.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/** One transparent pixel. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * Branch logo and cover (T-MERCHANT-008) on the real API, PostgreSQL and storage: whoever holds
 * store.settings uploads and attaches them, and every customer sees them on the store.
 */
describe('Store logo and cover (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let shop: { storeId: string; owner: Auth };
  let other: { storeId: string; owner: Auth };
  const http = () => world.http();

  async function upload(auth: Auth, purpose = 'STORE_IMAGE') {
    const ticket = (
      await http()
        .post('/api/v1/files/uploads')
        .set(auth)
        .send({ purpose, contentType: 'image/png', sizeBytes: PNG.byteLength })
        .expect(201)
    ).body.data as { fileId: string; uploadUrl: string; headers: Record<string, string> };
    const put = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(PNG),
      headers: ticket.headers,
    });
    expect(put.status).toBe(200);
    const done = await http()
      .post(`/api/v1/files/${ticket.fileId}/complete`)
      .set(auth)
      .send({})
      .expect(200);
    return { fileId: ticket.fileId, url: done.body.data.url as string };
  }

  const settings = (auth: Auth, storeId: string, body: object) =>
    http().patch(`/api/v1/merchant/stores/${storeId}`).set(auth).send(body);
  const seen = async () =>
    (await http().get(`/api/v1/stores/${shop.storeId}`).expect(200)).body.data as {
      logoUrl: string | null;
      coverUrl: string | null;
    };

  beforeAll(async () => {
    app = await createTestApp();
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    await setupStorage(app.get<AppEnv>(APP_ENV));
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    const geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
    other = await world.merchantWithStore(ops, geo);
  });

  afterAll(async () => {
    await app.close();
  });

  it('a store starts without pictures', async () => {
    expect(await seen()).toMatchObject({ logoUrl: null, coverUrl: null });
  });

  it('the owner sets a logo and a cover separately; customers see both', async () => {
    const logo = await upload(shop.owner);
    const cover = await upload(shop.owner);
    const first = await settings(shop.owner, shop.storeId, { logoFileId: logo.fileId });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({
      logoFileId: logo.fileId,
      logoUrl: logo.url,
      coverFileId: null,
      coverUrl: null,
    });
    await settings(shop.owner, shop.storeId, { coverFileId: cover.fileId }).expect(200);

    expect(await seen()).toMatchObject({ logoUrl: logo.url, coverUrl: cover.url });
    expect(logo.url).toContain('/store-images/');
    expect((await fetch(logo.url)).status).toBe(200); // anyone may load it

    // Other settings leave the pictures alone; null removes one of them.
    await settings(shop.owner, shop.storeId, { prepTimeMinutes: 25 }).expect(200);
    await settings(shop.owner, shop.storeId, { logoFileId: null }).expect(200);
    expect(await seen()).toMatchObject({ logoUrl: null, coverUrl: cover.url });
  });

  it("refuses another merchant's upload, a product picture and an unknown file", async () => {
    const theirs = await upload(other.owner);
    const product = await upload(shop.owner, 'PRODUCT_IMAGE');
    for (const logoFileId of [
      theirs.fileId,
      product.fileId,
      '0190f0e2-1111-7000-8000-000000000001',
    ]) {
      const refused = await settings(shop.owner, shop.storeId, { logoFileId }).expect(400);
      expect(refused.body.error.code).toBe('IMAGE_NOT_USABLE');
      expect(refused.body.error.details[0].field).toBe('logoFileId');
    }
  });

  it('nobody outside the branch can change its pictures', async () => {
    const theirs = await upload(other.owner);
    await settings(other.owner, shop.storeId, { logoFileId: theirs.fileId }).expect(404);
    const customer = await world.customer();
    await http()
      .post('/api/v1/files/uploads')
      .set(customer.auth)
      .send({ purpose: 'STORE_IMAGE', contentType: 'image/png', sizeBytes: 100 })
      .expect(403);
  });

  it('a deleted file disappears from the store instead of breaking it', async () => {
    const logo = await upload(shop.owner);
    await settings(shop.owner, shop.storeId, { logoFileId: logo.fileId }).expect(200);
    // Not even another portal account may remove it.
    await http().delete(`/api/v1/files/${logo.fileId}`).set(other.owner).expect(404);
    await http().delete(`/api/v1/files/${logo.fileId}`).set(shop.owner).expect(200);
    expect((await seen()).logoUrl).toBeNull();
  });

  it('an owner whose session lacks the second factor cannot remove a picture (D-061a)', async () => {
    const logo = await upload(shop.owner);
    await settings(shop.owner, shop.storeId, { logoFileId: logo.fileId }).expect(200);
    const { ownerId } = await world.prisma.storedFile.findUniqueOrThrow({
      where: { id: logo.fileId },
      select: { ownerId: true },
    });
    const allowed = (mfaVerified: boolean) =>
      app.get(FileRemovalRules).allows('STORE_IMAGE', logo.fileId, {
        userId: ownerId,
        mfaVerified,
        stepUpMethod: 'password',
      } as Principal);
    expect(await allowed(false)).toBe(false);
    expect(await allowed(true)).toBe(true);
  });

  describe('Operations take down an unsuitable picture (T-MERCHANT-010)', () => {
    const takeDown = (auth: Auth, fileId: string, reason = 'Shows another brand') =>
      http().post(`/api/v1/admin/files/${fileId}/take-down`).set(auth).send({ reason });

    it('a cover is gone for customers, from storage and for good; the reason is audited', async () => {
      const cover = await upload(shop.owner);
      await settings(shop.owner, shop.storeId, { coverFileId: cover.fileId }).expect(200);
      expect((await seen()).coverUrl).toBe(cover.url);

      await takeDown(ops, cover.fileId, '  Shows another brand  ').expect(200);
      expect((await seen()).coverUrl).toBeNull();
      expect((await fetch(cover.url)).status).toBe(404);
      const again = await settings(shop.owner, shop.storeId, { coverFileId: cover.fileId });
      expect(again.body.error.code).toBe('IMAGE_NOT_USABLE');
      await takeDown(ops, cover.fileId).expect(404); // already gone

      const audits = await world.prisma.auditLog.findMany({
        where: { action: 'file.taken_down', resourceId: cover.fileId },
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]!.metadata).toMatchObject({
        purpose: 'STORE_IMAGE',
        reason: 'Shows another brand',
      });
    });

    it("a product's picture is listed for staff, then gone from the menu", async () => {
      const list = () => http().get(`/api/v1/admin/stores/${shop.storeId}/product-pictures`);
      const picture = await upload(shop.owner, 'PRODUCT_IMAGE');
      const branch = `/api/v1/merchant/stores/${shop.storeId}`;
      const category = await http()
        .post(`${branch}/categories`)
        .set(shop.owner)
        .send({ name: 'Mains' })
        .expect(201);
      const create = async (name: string) =>
        (
          await http()
            .post(`${branch}/products`)
            .set(shop.owner)
            .send({ categoryId: category.body.data.id, name, priceMinor: '1000' })
            .expect(201)
        ).body.data.id as string;
      const productId = await create('Zurbian');
      await create('Plain rice');
      await http()
        .patch(`${branch}/products/${productId}`)
        .set(shop.owner)
        .send({ imageFileId: picture.fileId })
        .expect(200);

      expect((await list().set(ops).expect(200)).body.data).toEqual([
        { productId, name: 'Zurbian', nameAr: null, fileId: picture.fileId, url: picture.url },
      ]);
      await takeDown(ops, picture.fileId).expect(200);
      expect((await list().set(ops).expect(200)).body.data).toEqual([]);
      const menu = await http().get(`/api/v1/stores/${shop.storeId}/products`).expect(200);
      const product = (menu.body.data as { id: string; imageUrl: string | null }[]).find(
        (p) => p.id === productId,
      );
      expect(product).toMatchObject({ imageUrl: null });
      await list().set(shop.owner).expect(403);
      await http()
        .get('/api/v1/admin/stores/0190f0e2-1111-7000-8000-000000000001/product-pictures')
        .set(ops)
        .expect(404);
    });

    it('needs merchants.manage and a reason, and reaches no other kind of file', async () => {
      const logo = await upload(shop.owner);
      await takeDown(shop.owner, logo.fileId).expect(403);
      await takeDown(await world.staff('SUPPORT'), logo.fileId).expect(403);
      await takeDown(ops, logo.fileId, '  x ').expect(400);
      expect((await fetch(logo.url)).status).toBe(200);

      const admin = await world.staff('SUPER_ADMIN');
      const branding = await upload(admin, 'BRANDING_ASSET');
      await takeDown(admin, branding.fileId).expect(404);
      expect((await fetch(branding.url)).status).toBe(200);
    });

    it('two staff at once: one take-down, one audit entry', async () => {
      const logo = await upload(shop.owner);
      const answers = await Promise.all([takeDown(ops, logo.fileId), takeDown(ops, logo.fileId)]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 404]);
      expect(
        await world.prisma.auditLog.count({
          where: { action: 'file.taken_down', resourceId: logo.fileId },
        }),
      ).toBe(1);
    });
  });
});
