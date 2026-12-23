import type { INestApplication } from '@nestjs/common';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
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
 * Branch logo and cover (T-MERCHANT-007) on the real API, PostgreSQL and storage: whoever holds
 * store.settings uploads and attaches them, and every customer sees them on the store.
 */
describe('Store logo and cover (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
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
    const ops = await world.staff('OPS_ADMIN');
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
});
