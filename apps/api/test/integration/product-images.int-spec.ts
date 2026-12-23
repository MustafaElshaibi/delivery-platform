import type { INestApplication } from '@nestjs/common';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { runFileRemovals } from '../helpers/file-removal.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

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
 * Product images (T-CATALOG-003) on the real API, PostgreSQL and SeaweedFS: merchants upload a
 * picture, it is stored without identifying metadata, attached only by the uploader with
 * catalog.manage, and every customer sees it on the menu.
 */
describe('Product images (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let shop: { storeId: string; owner: Auth };
  let other: { storeId: string; owner: Auth };
  let ops: Auth;
  let categoryId: string;
  let productId: string;
  const http = () => world.http();

  async function upload(auth: Auth, bytes: Uint8Array, expectStatus = 200) {
    const ticket = (
      await http()
        .post('/api/v1/files/uploads')
        .set(auth)
        .send({ purpose: 'PRODUCT_IMAGE', contentType: 'image/jpeg', sizeBytes: bytes.byteLength })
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

  const setImage = (auth: Auth, storeId: string, imageFileId: string | null) =>
    http()
      .patch(`/api/v1/merchant/stores/${storeId}/products/${productId}`)
      .set(auth)
      .send({ imageFileId });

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
    const cat = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    categoryId = cat.body.data.id as string;
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId, name: 'Mandi', priceMinor: '250000' })
      .expect(201);
    productId = product.body.data.id as string;
  });

  afterAll(async () => {
    await app.close();
  });

  it('a merchant uploads a photo; it is stored without its location and keeps its orientation', async () => {
    const { body } = await upload(shop.owner, photo());
    const file = body.data as { url: string; isPublic: boolean };
    expect(file.isPublic).toBe(true);
    const stored = Buffer.from(await (await fetch(file.url)).arrayBuffer());
    expect(stored.includes(Buffer.from('GPS'))).toBe(false);
    expect(stored.includes(Buffer.from('JFIF'))).toBe(true);
    const at = stored.indexOf(Buffer.from([0x01, 0x12, 0x00, 0x03]));
    expect(at).toBeGreaterThan(0);
    expect(stored[at + 9]).toBe(6);
  });

  it('the picture is attached to the product and shown on the merchant and customer menus', async () => {
    const { fileId, body } = await upload(shop.owner, photo());
    const url = (body.data as { url: string }).url;
    const updated = await setImage(shop.owner, shop.storeId, fileId).expect(200);
    expect(updated.body.data).toMatchObject({ imageFileId: fileId, imageUrl: url });

    const menu = await http().get(`/api/v1/stores/${shop.storeId}/products`).expect(200);
    expect(menu.body.data).toEqual([expect.objectContaining({ id: productId, imageUrl: url })]);
    const detail = await http().get(`/api/v1/products/${productId}`).expect(200);
    expect(detail.body.data.imageUrl).toBe(url);
    expect((await fetch(url)).status).toBe(200); // anyone may load it

    // Removing the picture.
    const cleared = await setImage(shop.owner, shop.storeId, null).expect(200);
    expect(cleared.body.data).toMatchObject({ imageFileId: null, imageUrl: null });
  });

  it("another merchant cannot attach someone else's upload, nor change another branch", async () => {
    const mine = await upload(shop.owner, photo());
    const theirs = await upload(other.owner, photo());
    // The other owner's file on this product: refused even for this branch's owner.
    const refused = await setImage(shop.owner, shop.storeId, theirs.fileId).expect(400);
    expect(refused.body.error.code).toBe('IMAGE_NOT_USABLE');
    // A file that does not exist, or is not a product image.
    const unknown = await setImage(
      shop.owner,
      shop.storeId,
      '0190f0e2-1111-7000-8000-000000000001',
    );
    expect(unknown.body.error.code).toBe('IMAGE_NOT_USABLE');
    // The other owner cannot touch this branch's product at all (outside scope: 404).
    await setImage(other.owner, shop.storeId, mine.fileId).expect(404);
  });

  it('customers cannot upload product images', async () => {
    const customer = await world.customer();
    await http()
      .post('/api/v1/files/uploads')
      .set(customer.auth)
      .send({ purpose: 'PRODUCT_IMAGE', contentType: 'image/jpeg', sizeBytes: 100 })
      .expect(403);
  });

  it('an image too large to show is refused at completion and cannot be attached', async () => {
    const { fileId, body } = await upload(shop.owner, photo(9000, 100), 422);
    expect(body.error.code).toBe('FILE_CONTENT_REJECTED');
    expect(body.error.details[0].issue).toMatch(/larger than/);
    expect((await setImage(shop.owner, shop.storeId, fileId)).body.error.code).toBe(
      'IMAGE_NOT_USABLE',
    );
  });

  it('a deleted picture disappears from the menu instead of breaking it', async () => {
    const { fileId } = await upload(shop.owner, photo());
    await setImage(shop.owner, shop.storeId, fileId).expect(200);
    await http().delete(`/api/v1/files/${fileId}`).set(shop.owner).expect(200);
    const detail = await http().get(`/api/v1/products/${productId}`).expect(200);
    expect(detail.body.data.imageUrl).toBeNull();
  });

  describe('staff take a picture down (T-MERCHANT-010)', () => {
    const takeDown = (auth: Auth, storeId: string, id: string, body: Record<string, unknown>) =>
      http()
        .post(`/api/v1/admin/stores/${storeId}/products/${id}/picture-removal`)
        .set(auth)
        .send(body);
    const audited = (resourceId: string) =>
      app.get(PrismaService).auditLog.findMany({
        where: { action: 'catalog.product_picture_removed', resourceId },
      });

    it('it leaves every product that shows it, is deleted for good and is audited', async () => {
      const { fileId, body: done } = await upload(shop.owner, photo());
      const url = (done.data as { url: string }).url;
      await setImage(shop.owner, shop.storeId, fileId).expect(200);
      const second = await http()
        .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
        .set(shop.owner)
        .send({ categoryId, name: 'Fahsa', priceMinor: '180000' })
        .expect(201);
      const secondId = second.body.data.id as string;
      await http()
        .patch(`/api/v1/merchant/stores/${shop.storeId}/products/${secondId}`)
        .set(shop.owner)
        .send({ imageFileId: fileId })
        .expect(200);
      const body = { fileId, reason: 'Picture of another brand' };

      await takeDown(shop.owner, shop.storeId, productId, body).expect(403);
      const support = await world.staff('SUPPORT');
      await takeDown(support, shop.storeId, productId, body).expect(403);
      await takeDown(ops, shop.storeId, productId, { fileId }).expect(400);
      await takeDown(ops, shop.storeId, productId, { fileId, reason: '    ' }).expect(400);
      await takeDown(ops, other.storeId, productId, body).expect(404); // not that branch's product
      const listed = await http()
        .get(`/api/v1/admin/stores/${shop.storeId}/products`)
        .set(ops)
        .expect(200);
      expect(listed.body.data).toContainEqual(
        expect.objectContaining({ id: productId, imageFileId: fileId, imageUrl: url }),
      );

      await takeDown(ops, shop.storeId, productId, body).expect(200);
      const menu = await http().get(`/api/v1/stores/${shop.storeId}/products`).expect(200);
      expect((menu.body.data as { imageUrl: string | null }[]).map((p) => p.imageUrl)).toEqual([
        null,
        null,
      ]);
      await runFileRemovals(app, fileId);
      expect((await fetch(url)).status).toBe(404);
      const again = await setImage(shop.owner, shop.storeId, fileId).expect(400);
      expect(again.body.error.code).toBe('IMAGE_NOT_USABLE');
      for (const id of [productId, secondId]) {
        const [entry, ...more] = await audited(id);
        expect(more).toEqual([]);
        expect(entry!.metadata).toMatchObject({
          storeId: shop.storeId,
          fileId,
          reason: 'Picture of another brand',
        });
      }
    });

    it('a picture the merchant replaced meanwhile stays', async () => {
      const old = await upload(shop.owner, photo());
      const next = await upload(shop.owner, photo());
      await setImage(shop.owner, shop.storeId, next.fileId).expect(200);
      const stale = await takeDown(ops, shop.storeId, productId, {
        fileId: old.fileId,
        reason: 'Looked at the old one',
      }).expect(409);
      expect(stale.body.error.code).toBe('PRODUCT_PICTURE_CHANGED');
      const detail = await http().get(`/api/v1/products/${productId}`).expect(200);
      expect(detail.body.data.imageUrl).toBe((next.body.data as { url: string }).url);
    });

    it('two staff at once: one removes it, the other is told it is gone', async () => {
      const { fileId } = await upload(shop.owner, photo());
      await setImage(shop.owner, shop.storeId, fileId).expect(200);
      const before = (await audited(productId)).length;
      const results = await Promise.all(
        ['First', 'Second'].map((reason) =>
          takeDown(ops, shop.storeId, productId, { fileId, reason }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
      expect(results.find((r) => r.status === 404)!.body.error.code).toBe(
        'PRODUCT_PICTURE_NOT_FOUND',
      );
      expect(await audited(productId)).toHaveLength(before + 1);
    });
  });
});
