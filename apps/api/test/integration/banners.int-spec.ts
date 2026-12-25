import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PublicBanners } from '../../src/modules/banners/application/public-banners.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { runFileRemovals } from '../helpers/file-removal.js';
import { type Auth, CRATER, marketplace, OUTSIDE, rand } from '../helpers/marketplace.js';

const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  ),
);

interface BannerView {
  id: string;
  imageFileId: string;
  imageUrl: string | null;
  altAr: string;
  altEn: string;
  link: {
    type: string;
    storeId: string | null;
    storeTypeCode: string | null;
    available: boolean;
  } | null;
  position: number;
  enabled: boolean;
  state: string;
  version: number;
}
interface PublicBanner {
  id: string;
  imageUrl: string;
  altAr: string;
  altEn: string;
  link: { type: string; storeId: string | null; storeTypeCode: string | null } | null;
}

const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();

/**
 * Home banners per market (T-CONTENT-001, D-070) on the real API, PostgreSQL, Redis and
 * SeaweedFS. Each test works in its own market, so banners of one never appear in another.
 */
describe('Home banners (real API + PostgreSQL + Redis + storage)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let superAdmin: Auth;
  const http = () => world.http();

  type Geo = { marketId: string; cityId: string; areaId: string };

  async function upload(auth: Auth, bytes = PNG): Promise<string> {
    const ticket = (
      await http()
        .post('/api/v1/files/uploads')
        .set(auth)
        .send({ purpose: 'HOME_BANNER', contentType: 'image/png', sizeBytes: bytes.byteLength })
        .expect(201)
    ).body.data as { fileId: string; uploadUrl: string; headers: Record<string, string> };
    const put = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      body: bytes,
      headers: ticket.headers,
    });
    expect(put.status).toBe(200);
    await http().post(`/api/v1/files/${ticket.fileId}/complete`).set(auth).send({}).expect(200);
    return ticket.fileId;
  }

  const body = (imageFileId: string, over: Record<string, unknown> = {}) => ({
    imageFileId,
    altAr: 'عرض الأسبوع',
    altEn: 'Offer of the week',
    startsAt: hours(-1),
    endsAt: hours(24),
    position: 10,
    enabled: true,
    ...over,
  });
  const create = (marketId: string, data: object, auth = ops) =>
    http().post(`/api/v1/admin/markets/${marketId}/banners`).set(auth).send(data);
  const add = async (marketId: string, over: Record<string, unknown> = {}): Promise<BannerView> =>
    (await create(marketId, body(await upload(ops), over)).expect(201)).body.data;
  const patch = (bannerId: string, data: object, auth = ops) =>
    http().patch(`/api/v1/admin/banners/${bannerId}`).set(auth).send(data);
  const remove = (bannerId: string, expectedVersion: number, auth = ops) =>
    http().post(`/api/v1/admin/banners/${bannerId}/removal`).set(auth).send({ expectedVersion });
  const list = async (marketId: string): Promise<BannerView[]> =>
    (await http().get(`/api/v1/admin/markets/${marketId}/banners`).set(ops).expect(200)).body.data;
  const seen = async (marketId: string, point = CRATER): Promise<PublicBanner[]> =>
    (
      await http()
        .get('/api/v1/banners')
        .query({ lat: point.lat, lng: point.lng, marketId })
        .expect(200)
    ).body.data;
  const ids = (banners: { id: string }[]) => banners.map((b) => b.id);
  const auditOf = (bannerId: string) =>
    prisma.auditLog.findMany({
      where: { resourceType: 'banner', resourceId: bannerId },
      orderBy: { occurredAt: 'asc' },
    });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    await setupStorage(app.get<AppEnv>(APP_ENV));
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    superAdmin = await world.staff('SUPER_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('management', () => {
    let geo: Geo;
    beforeAll(async () => {
      geo = await world.geography(ops);
    });

    it('creates, orders, edits, switches off and removes, auditing each change', async () => {
      const second = await add(geo.marketId, { position: 20 });
      const first = await add(geo.marketId, { position: 5, altEn: '  First \n banner ' });
      expect(first).toMatchObject({
        altEn: 'First banner',
        state: 'ACTIVE',
        version: 0,
        link: null,
      });
      expect(ids(await list(geo.marketId))).toEqual([first.id, second.id]);
      const shown = await seen(geo.marketId);
      expect(ids(shown)).toEqual([first.id, second.id]);
      expect(shown[0]).toEqual({
        id: first.id,
        imageUrl: first.imageUrl,
        altAr: 'عرض الأسبوع',
        altEn: 'First banner',
        link: null,
      });
      expect((await fetch(shown[0]!.imageUrl)).status).toBe(200);

      // Order.
      await patch(second.id, { expectedVersion: 0, position: 1 }).expect(200);
      expect(ids(await seen(geo.marketId))).toEqual([second.id, first.id]);
      // Off.
      const off = await patch(second.id, { expectedVersion: 1, enabled: false }).expect(200);
      expect(off.body.data).toMatchObject({ state: 'OFF', version: 2 });
      expect(ids(await seen(geo.marketId))).toEqual([first.id]);
      // Remove: gone from both lists, the picture deleted.
      await remove(second.id, 2).expect(200);
      expect(ids(await list(geo.marketId))).toEqual([first.id]);
      await patch(second.id, { expectedVersion: 3, enabled: true }).expect(404);
      await remove(second.id, 3).expect(404);
      await runFileRemovals(app, second.imageFileId);
      expect((await fetch(second.imageUrl!)).status).not.toBe(200);
      expect(await prisma.banner.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({
        enabled: false,
      });

      const trail = await auditOf(second.id);
      expect(trail.map((a) => a.action)).toEqual([
        'banner.created',
        'banner.updated',
        'banner.updated',
        'banner.removed',
      ]);
      expect(trail.every((a) => a.actorId !== null)).toBe(true);
      expect(trail[1]!.metadata).toMatchObject({
        marketId: geo.marketId,
        before: { position: 20 },
        after: { position: 1 },
      });
    });

    it('replaces a picture, deleting the old one', async () => {
      const banner = await add(geo.marketId);
      const next = await upload(superAdmin);
      // Only a picture the same person uploaded.
      const refused = await patch(banner.id, { expectedVersion: 0, imageFileId: next }).expect(400);
      expect(refused.body.error.code).toBe('IMAGE_NOT_USABLE');
      const done = await patch(
        banner.id,
        { expectedVersion: 0, imageFileId: next },
        superAdmin,
      ).expect(200);
      expect(done.body.data.imageFileId).toBe(next);
      await runFileRemovals(app, banner.imageFileId);
      expect((await fetch(banner.imageUrl!)).status).not.toBe(200);
      expect((await fetch(done.body.data.imageUrl as string)).status).toBe(200);
    });

    it('a picture a banner shows cannot be deleted as a file', async () => {
      const banner = await add(geo.marketId);
      await http().delete(`/api/v1/files/${banner.imageFileId}`).set(ops).expect(404);
      const unused = await upload(ops);
      const finance = await world.staff('FINANCE');
      await http().delete(`/api/v1/files/${unused}`).set(finance).expect(404);
      await http().delete(`/api/v1/files/${unused}`).set(ops).expect(200);
    });

    it('refuses bad input and pictures that are not a finished banner upload', async () => {
      const file = await upload(ops);
      const refused = async (over: Record<string, unknown>) =>
        (await create(geo.marketId, body(file, over)).expect(400)).body.error.code as string;
      for (const over of [
        { altAr: '' },
        { altEn: '   ' },
        { altEn: 'x'.repeat(151) },
        { startsAt: '2027-01-01T10:00:00' }, // no offset
        { endsAt: 'soon' },
        { startsAt: hours(2), endsAt: hours(1) },
        { position: -1 },
        { position: 1.5 },
        { enabled: 'yes' },
        { url: 'https://example.test' }, // no free-form links
        { link: { type: 'URL', url: 'https://example.test' } },
        { link: { type: 'STORE' } },
        { link: { type: 'STORE_TYPE', storeId: randomUUID() } },
      ]) {
        expect(await refused(over)).toBe('VALIDATION_FAILED');
      }
      expect(await refused({ imageFileId: randomUUID() })).toBe('IMAGE_NOT_USABLE');
      const pending = (
        await http()
          .post('/api/v1/files/uploads')
          .set(ops)
          .send({ purpose: 'HOME_BANNER', contentType: 'image/png', sizeBytes: PNG.byteLength })
          .expect(201)
      ).body.data.fileId as string;
      expect(await refused({ imageFileId: pending })).toBe('IMAGE_NOT_USABLE');
      await create(randomUUID(), body(file)).expect(404);
      const good = (await create(geo.marketId, body(file)).expect(201)).body.data as BannerView;
      const again = await create(geo.marketId, body(file)).expect(409);
      expect(again.body.error.code).toBe('BANNER_IMAGE_IN_USE');
      await patch(good.id, { expectedVersion: 0 }).expect(400);
      await patch(good.id, { expectedVersion: 0, position: null }).expect(400);
      await patch(good.id, { expectedVersion: 0, altAr: null }).expect(400);
      await patch(good.id, { expectedVersion: 0, endsAt: hours(-48) }).expect(400);
    });

    it('holds the upload checks: type, size and content', async () => {
      const start = (data: object, auth = ops) =>
        http()
          .post('/api/v1/files/uploads')
          .set(auth)
          .send({ purpose: 'HOME_BANNER', sizeBytes: 100, contentType: 'image/png', ...data });
      await start({ contentType: 'image/svg+xml' }).expect(400);
      await start({ contentType: 'application/pdf' }).expect(400);
      await start({ sizeBytes: 2 * 1024 * 1024 + 1 }).expect(400);
      const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
      const ticket = (await start({ sizeBytes: html.byteLength }).expect(201)).body.data;
      await fetch(ticket.uploadUrl, { method: 'PUT', body: html, headers: ticket.headers });
      const res = await http()
        .post(`/api/v1/files/${ticket.fileId}/complete`)
        .set(ops)
        .send({})
        .expect(422);
      expect(res.body.error.code).toBe('FILE_CONTENT_REJECTED');
    });

    it('is for staff with banners.manage only', async () => {
      const banner = await add(geo.marketId);
      const file = await upload(ops);
      const merchant = await world.merchantWithStore(ops, geo);
      const customer = await world.customer();
      const finance = await world.staff('FINANCE');
      const support = await world.staff('SUPPORT');
      for (const auth of [finance, support, merchant.owner, customer.auth]) {
        await create(geo.marketId, body(file), auth).expect(403);
        await patch(banner.id, { expectedVersion: 0, enabled: false }, auth).expect(403);
        await remove(banner.id, 0, auth).expect(403);
        await http().get(`/api/v1/admin/markets/${geo.marketId}/banners`).set(auth).expect(403);
        await http()
          .post('/api/v1/files/uploads')
          .set(auth)
          .send({ purpose: 'HOME_BANNER', contentType: 'image/png', sizeBytes: 100 })
          .expect(403);
      }
      await http().get(`/api/v1/admin/markets/${geo.marketId}/banners`).expect(401);
      expect((await list(geo.marketId)).find((b) => b.id === banner.id)!.version).toBe(0);
    });

    it('the database holds its rules', async () => {
      const banner = await add(geo.marketId);
      const other = await world.geography(ops);
      const store = await world.merchantWithStore(ops, geo);
      await expect(prisma.banner.delete({ where: { id: banner.id } })).rejects.toThrow();
      const set = (data: object) => prisma.banner.update({ where: { id: banner.id }, data });
      await expect(set({ marketId: other.marketId })).rejects.toThrow(/another market/);
      await expect(set({ storeId: store.storeId, storeTypeCode: 'RESTAURANT' })).rejects.toThrow();
      await expect(set({ endsAt: new Date(0) })).rejects.toThrow();
      await expect(set({ altEn: ' ' })).rejects.toThrow();
      await expect(set({ position: -1 })).rejects.toThrow();
      await set({ removedAt: new Date() });
      await expect(set({ removedAt: null })).rejects.toThrow(/removed banner/);
    });
  });

  describe('links and what customers see', () => {
    let geo: Geo;
    let elsewhere: Geo;
    let shop: { merchantId: string; storeId: string };
    let foreign: { merchantId: string; storeId: string };
    beforeAll(async () => {
      geo = await world.geography(ops);
      elsewhere = await world.geography(ops);
      shop = await world.merchantWithStore(ops, geo);
      foreign = await world.merchantWithStore(ops, elsewhere);
    });

    const toStore = (storeId: string) => ({ link: { type: 'STORE', storeId } });
    const toType = (storeTypeCode: string) => ({ link: { type: 'STORE_TYPE', storeTypeCode } });

    it('offers as targets only this market, and refuses every other link', async () => {
      const targets = (
        await http()
          .get(`/api/v1/admin/markets/${geo.marketId}/banner-targets`)
          .set(ops)
          .expect(200)
      ).body.data as { stores: { id: string }[]; storeTypes: { code: string }[] };
      expect(targets.stores.map((s) => s.id)).toEqual([shop.storeId]);
      expect(targets.storeTypes.map((t) => t.code)).toEqual(['RESTAURANT', 'GROCERY']);
      const searched = await http()
        .get(`/api/v1/admin/markets/${geo.marketId}/banner-targets`)
        .query({ q: 'no such store' })
        .set(ops)
        .expect(200);
      expect(searched.body.data.stores).toEqual([]);

      const file = await upload(ops);
      for (const link of [
        toStore(foreign.storeId),
        toStore(randomUUID()),
        toType('BAKERY'), // not switched on here
        toType('NOPE'),
      ]) {
        const res = await create(geo.marketId, body(file, link)).expect(400);
        expect(res.body.error.code).toBe('BANNER_LINK_INVALID');
      }
      const banner = (await create(geo.marketId, body(file)).expect(201)).body.data as BannerView;
      await patch(banner.id, { expectedVersion: 0, ...toStore(foreign.storeId) }).expect(400);
      const linked = await patch(banner.id, {
        expectedVersion: 0,
        ...toStore(shop.storeId),
      }).expect(200);
      expect(linked.body.data.link).toMatchObject({ storeId: shop.storeId, available: true });
      const unlinked = await patch(banner.id, { expectedVersion: 1, link: null }).expect(200);
      expect(unlinked.body.data.link).toBeNull();
      await remove(banner.id, 2).expect(200);
    });

    it('shows a store link only while the store is visible and delivers to the address', async () => {
      const banner = await add(geo.marketId, toStore(shop.storeId));
      const linkOf = async () => (await seen(geo.marketId)).find((b) => b.id === banner.id)?.link;
      expect(await linkOf()).toEqual({
        type: 'STORE',
        storeId: shop.storeId,
        storeTypeCode: null,
      });
      const set = (data: object) => prisma.store.update({ where: { id: shop.storeId }, data });
      for (const status of ['PAUSED', 'SUSPENDED', 'CLOSED'] as const) {
        await set({ status });
        expect(await linkOf()).toBeUndefined();
      }
      // A closed branch is no target any more, but the banner already there can still be changed.
      await patch(banner.id, { expectedVersion: 0, position: 3 }).expect(200);
      const other = await upload(ops);
      await create(geo.marketId, body(other, toStore(shop.storeId))).expect(400);
      await set({ status: 'ACTIVE' });
      expect(await linkOf()).toBeDefined();

      // Own couriers only, and it has none: it cannot deliver anywhere.
      await set({ deliveryMode: 'STORE_ONLY' });
      expect(await linkOf()).toBeUndefined();
      await set({ deliveryMode: 'PLATFORM_ONLY' });

      // Its delivery areas do not include the address.
      await set({ coverageMode: 'SELECTED_AREAS' });
      expect(await linkOf()).toBeUndefined();
      await set({ coverageMode: 'CITY_WIDE' });
      expect(await linkOf()).toBeDefined();

      // The merchant suspended.
      await prisma.merchant.update({
        where: { id: shop.merchantId },
        data: { status: 'SUSPENDED' },
      });
      expect(await linkOf()).toBeUndefined();
      await prisma.merchant.update({ where: { id: shop.merchantId }, data: { status: 'ACTIVE' } });
      await remove(banner.id, 1).expect(200);
    });

    it('shows a kind link only while the kind is on and has a store at the address', async () => {
      const restaurants = await add(geo.marketId, toType('RESTAURANT'));
      const groceries = await add(geo.marketId, toType('GROCERY')); // no grocery store here
      expect(ids(await seen(geo.marketId))).toEqual([restaurants.id]);
      const types = (await http().get('/api/v1/admin/store-types').set(ops).expect(200)).body
        .data as { id: string; code: string }[];
      const restaurant = types.find((t) => t.code === 'RESTAURANT')!;
      const enable = (enabled: boolean) =>
        http()
          .put(`/api/v1/admin/store-types/${restaurant.id}/markets/${geo.marketId}`)
          .set(ops)
          .send({ enabled })
          .expect(200);
      await enable(false);
      expect(await seen(geo.marketId)).toEqual([]);
      const listed = (await list(geo.marketId)).find((b) => b.id === restaurants.id)!;
      expect(listed.link).toMatchObject({ available: false });
      // Switched-off kinds can still be edited, not newly linked.
      await patch(restaurants.id, { expectedVersion: 0, enabled: false }).expect(200);
      await enable(true);
      await remove(restaurants.id, 1).expect(200);
      await remove(groceries.id, 0).expect(200);
    });

    it("shows only the point's market, only while the period runs", async () => {
      const running = await add(geo.marketId);
      const later = await add(geo.marketId, { startsAt: hours(1), endsAt: hours(2) });
      const over = await add(geo.marketId, { startsAt: hours(-2), endsAt: hours(-1) });
      expect(later.state).toBe('SCHEDULED');
      expect(over.state).toBe('ENDED');
      expect(ids(await seen(geo.marketId))).toEqual([running.id]);
      expect(await seen(elsewhere.marketId)).toEqual([]);
      expect(await seen(geo.marketId, OUTSIDE)).toEqual([]);

      // From its start up to, not including, its end.
      const customers = app.get(PublicBanners);
      const at = async (iso: string, offset = 0) =>
        ids(await customers.near(CRATER, geo.marketId, new Date(Date.parse(iso) + offset)));
      const row = await prisma.banner.findUniqueOrThrow({ where: { id: later.id } });
      expect(await at(row.startsAt.toISOString(), -1)).not.toContain(later.id);
      expect(await at(row.startsAt.toISOString())).toContain(later.id);
      expect(await at(row.endsAt.toISOString(), -1)).toContain(later.id);
      expect(await at(row.endsAt.toISOString())).not.toContain(later.id);

      await http().get('/api/v1/banners').expect(400);
      await http().get('/api/v1/banners').query({ lat: 91, lng: 0 }).expect(400);
    });

    it('leaves out a banner whose picture is gone', async () => {
      const market = await world.geography(ops);
      const banner = await add(market.marketId);
      await prisma.storedFile.update({
        where: { id: banner.imageFileId },
        data: { status: 'DELETED', deletedAt: new Date(), deletedById: randomUUID() },
      });
      expect(await seen(market.marketId)).toEqual([]);
      expect((await list(market.marketId))[0]!.imageUrl).toBeNull();
    });
  });

  describe('two staff at once', () => {
    let geo: Geo;
    beforeAll(async () => {
      geo = await world.geography(ops);
    });

    it('one of two edits of the same version wins', async () => {
      const banner = await add(geo.marketId);
      const results = await Promise.all([
        patch(banner.id, { expectedVersion: 0, position: 1 }),
        patch(banner.id, { expectedVersion: 0, position: 2 }, superAdmin),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.error.code).toBe(
        'BANNER_VERSION_CONFLICT',
      );
      expect((await auditOf(banner.id)).map((a) => a.action)).toEqual([
        'banner.created',
        'banner.updated',
      ]);
    });

    it('an edit and a removal of the same version never both happen', async () => {
      const banner = await add(geo.marketId);
      const results = await Promise.all([
        patch(banner.id, { expectedVersion: 0, position: 1 }),
        remove(banner.id, 0, superAdmin),
      ]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await auditOf(banner.id)).toHaveLength(2);
    });

    it('one picture makes one banner', async () => {
      const file = await upload(ops);
      const results = await Promise.all([
        create(geo.marketId, body(file)),
        create(geo.marketId, body(file)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await prisma.banner.count({ where: { imageFileId: file } })).toBe(1);
    });

    it('the limit of a market holds', async () => {
      const market = await world.geography(ops);
      const me = await http().get('/api/v1/me').set(ops).expect(200);
      const userId = me.body.data.id as string;
      await prisma.banner.createMany({
        data: Array.from({ length: 99 }, (_, i) => ({
          marketId: market.marketId,
          imageFileId: randomUUID(),
          altAr: 'ا',
          altEn: `filler ${i} ${rand()}`,
          startsAt: new Date(),
          endsAt: new Date(Date.now() + 1000),
          position: i,
          enabled: false,
          createdById: userId,
          updatedById: userId,
        })),
      });
      const files = [await upload(ops), await upload(ops)];
      const results = await Promise.all(files.map((f) => create(market.marketId, body(f))));
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(results.find((r) => r.status === 422)!.body.error.code).toBe('BANNER_LIMIT_REACHED');
    });
  });
});
