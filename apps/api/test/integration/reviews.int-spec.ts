import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { RatingAggregateStore } from '../../src/modules/reviews/application/rating-aggregate-store.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

/**
 * T-REVIEW-001 against the real API and PostgreSQL: who may review what and for how long, one
 * review per order under parallel writes, the rating aggregates under concurrency and their
 * rebuild, moderation, what each audience sees, and the database guards.
 */
type Customer = Awaited<ReturnType<ReturnType<typeof marketplace>['customer']>>;

const DEFAULTS = {
  enabled: true,
  windowDays: 14,
  editWindowHours: 24,
  publicComments: false,
  minCountForAverage: 5,
};
const STAFF_NAME = 'Moderating Person';

describe('Reviews (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let support: Auth;

  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const get = (auth: Auth, path: string) => http().get(`/api/v1${path}`).set(auth);
  const open = (path: string) => http().get(`/api/v1${path}`);
  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);
  const put = (auth: Auth, orderId: string, body: object, idempotencyKey = key()) =>
    http()
      .put(`/api/v1/orders/${orderId}/review`)
      .set(auth)
      .set('Idempotency-Key', idempotencyKey)
      .send(body);
  const moderate = (auth: Auth, reviewId: string, action: 'hide' | 'restore', reason: string) =>
    http().post(`/api/v1/admin/reviews/${reviewId}/${action}`).set(auth).send({ reason });
  const reviewOf = (orderId: string) => prisma.review.findUniqueOrThrow({ where: { orderId } });
  const aggregate = async (storeId: string) => {
    const row = await prisma.storeRatingAggregate.findUnique({ where: { storeId } });
    return row ? [Number(row.ratingSum), row.ratingCount] : [0, 0];
  };
  /** The visible reviews of a branch, summed directly. */
  const recomputed = async (storeId: string) => {
    const rows = await prisma.review.findMany({ where: { storeId, hiddenAt: null } });
    return [rows.reduce((sum, r) => sum + r.storeRating, 0), rows.length];
  };

  /** A market with one branch and one online courier, with its own review rules. */
  async function branch(rules: Partial<typeof DEFAULTS> = {}) {
    const priced = await orders.pricedShop(ops);
    await orders.setPolicy(ops, 'reviews.rules', 'MARKET', priced.geo.marketId, {
      ...DEFAULTS,
      ...rules,
    });
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    return { ...priced, courier };
  }
  type Branch = Awaited<ReturnType<typeof branch>>;

  /** An order assigned to the branch's courier, ready to be handed over. */
  async function inDelivery(b: Branch, customer?: Customer) {
    const placed = await orders.placeOrder(b.shop, b.productId, customer ? { customer } : {});
    await orders.merchant(b.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({
      where: { orderId: placed.orderId },
    });
    await http()
      .post('/api/v1/courier/me/location')
      .set(b.courier.auth)
      .send({ ...near, recordedAt: new Date().toISOString() })
      .expect(200);
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(b.courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await act(b.courier.auth, delivery.id, 'arrived').expect(200);
    await orders.merchant(b.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(b.shop.owner, placed.orderId, 'ready').expect(200);
    await act(b.courier.auth, delivery.id, 'picked-up').expect(200);
    await act(b.courier.auth, delivery.id, 'departed').expect(200);
    return { ...placed, deliveryId: delivery.id };
  }

  async function delivered(b: Branch, customer?: Customer) {
    const order = await inDelivery(b, customer);
    await act(b.courier.auth, order.deliveryId, 'delivered', { collectedMinor: '170000' }).expect(
      200,
    );
    return order;
  }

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
    const me = (await get(support, '/me').expect(200)).body.data.id as string;
    await prisma.user.update({ where: { id: me }, data: { displayName: STAFF_NAME } });
  }, 180_000);

  afterAll(async () => {
    await app.close();
  });

  describe('who may review, and what', () => {
    let b: Branch;
    let done: Awaited<ReturnType<typeof delivered>>;

    beforeAll(async () => {
      b = await branch();
      done = await delivered(b);
    }, 120_000);

    it('refuses an order that is open, cancelled or failed', async () => {
      const refused = async (auth: Auth, orderId: string) => {
        const res = await put(auth, orderId, { storeRating: 5 });
        expect([res.status, res.body.error.code]).toEqual([422, 'REVIEW_ORDER_NOT_COMPLETED']);
        const state = (await get(auth, `/orders/${orderId}/review`).expect(200)).body.data;
        expect(state).toMatchObject({ canReview: false, review: null, reviewUntil: null });
        const order = (await get(auth, `/orders/${orderId}`).expect(200)).body.data;
        expect(order.review).toEqual({ canReview: false, reviewed: false });
      };

      const placed = await orders.placeOrder(b.shop, b.productId);
      await refused(placed.customer.auth, placed.orderId);

      await http()
        .post(`/api/v1/orders/${placed.orderId}/cancel`)
        .set(placed.customer.auth)
        .set('Idempotency-Key', key())
        .send({})
        .expect(200);
      await refused(placed.customer.auth, placed.orderId);

      const failed = await inDelivery(b);
      await act(b.courier.auth, failed.deliveryId, 'failed', {
        cause: 'GOODS_DAMAGED_OR_MISSING',
      }).expect(200);
      await refused(failed.customer.auth, failed.orderId);
      const incident = await prisma.deliveryIncident.findFirstOrThrow({
        where: { deliveryId: failed.deliveryId },
      });
      await http()
        .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
        .set(support)
        .send({ resolution: 'LOST', responsibleParty: 'UNDETERMINED', note: 'Goods lost' })
        .expect(200);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: failed.orderId } })).status).toBe(
        'FULFILLMENT_FAILED',
      );
      await refused(failed.customer.auth, failed.orderId);
      expect(await prisma.review.count({ where: { storeId: b.shop.storeId } })).toBe(0);
    });

    it('refuses another customer (404) and a missing idempotency key', async () => {
      const other = await world.customer();
      const res = await put(other.auth, done.orderId, { storeRating: 1 });
      expect([res.status, res.body.error.code]).toEqual([404, 'ORDER_NOT_FOUND']);
      await get(other.auth, `/orders/${done.orderId}/review`).expect(404);
      await http()
        .put(`/api/v1/orders/${done.orderId}/review`)
        .set(done.customer.auth)
        .send({ storeRating: 5 })
        .expect(400);
    });

    it('validates the ratings and the comment', async () => {
      for (const body of [
        {},
        { storeRating: 0 },
        { storeRating: 6 },
        { storeRating: 4.5 },
        { storeRating: '5' },
        { storeRating: 5, courierRating: 0 },
        { storeRating: 5, comment: 'a\u0000b' },
        { storeRating: 5, comment: 'bell\u0007' },
        { storeRating: 5, comment: 'x'.repeat(1001) },
        { storeRating: 5, hidden: true },
      ]) {
        const res = await put(done.customer.auth, done.orderId, body);
        expect([body, res.status]).toEqual([body, 400]);
      }
      expect(await prisma.review.count({ where: { orderId: done.orderId } })).toBe(0);
    });

    it('accepts one review of a delivered order, replays it and tells the order view', async () => {
      const before = (await get(done.customer.auth, `/orders/${done.orderId}`).expect(200)).body
        .data;
      expect(before.review).toEqual({ canReview: true, reviewed: false });
      const state = (await get(done.customer.auth, `/orders/${done.orderId}/review`).expect(200))
        .body.data;
      expect(state).toMatchObject({ canReview: true, canEdit: false, canRateCourier: true });
      expect(state.reviewUntil).not.toBeNull();

      const k = key();
      const body = { storeRating: 4, courierRating: 5, comment: '  طعام ممتاز\r\nشكرًا  ' };
      const first = await put(done.customer.auth, done.orderId, body, k).expect(200);
      expect(first.body.data.review).toMatchObject({
        storeRating: 4,
        courierRating: 5,
        comment: 'طعام ممتاز\nشكرًا',
        hidden: false,
      });
      expect(first.body.data).toMatchObject({ canReview: false, canEdit: true, reason: null });
      const replay = await put(done.customer.auth, done.orderId, body, k).expect(200);
      expect(replay.body.data).toEqual(first.body.data);
      const reused = await put(done.customer.auth, done.orderId, { storeRating: 1 }, k);
      expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

      const row = await reviewOf(done.orderId);
      expect(row).toMatchObject({
        customerId: done.customer.userId,
        storeId: b.shop.storeId,
        marketId: b.geo.marketId,
        courierId: b.courier.userId,
        revision: 1,
      });
      expect(row.editableUntil.getTime() - row.createdAt.getTime()).toBe(24 * 3_600_000);
      const events = await prisma.outboxMessage.findMany({
        where: { eventType: 'review.submitted', aggregateId: row.id },
      });
      expect(events.map((e) => e.payload)).toEqual([
        { reviewId: row.id, orderId: done.orderId, storeId: b.shop.storeId },
      ]);
      expect(await aggregate(b.shop.storeId)).toEqual([4, 1]);
      const after = (await get(done.customer.auth, `/orders/${done.orderId}`).expect(200)).body
        .data;
      expect(after.review).toEqual({ canReview: false, reviewed: true });
      // Nothing about the order, its money or the courier's pay changed.
      expect(after.status).toBe('COMPLETED');
      expect(after.version).toBe(before.version);
      expect(after.totals).toEqual(before.totals);
    });

    it('keeps the previous version of each edit and ignores an unchanged one', async () => {
      const edited = await put(done.customer.auth, done.orderId, {
        storeRating: 2,
        courierRating: null,
        comment: 'Cold',
      }).expect(200);
      expect(edited.body.data.review).toMatchObject({ storeRating: 2, courierRating: null });
      await put(done.customer.auth, done.orderId, { storeRating: 2, comment: ' Cold ' }).expect(
        200,
      );
      const row = await reviewOf(done.orderId);
      expect(row.revision).toBe(2);
      const history = await prisma.reviewRevision.findMany({ where: { reviewId: row.id } });
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        revision: 1,
        storeRating: 4,
        courierRating: 5,
        comment: 'طعام ممتاز\nشكرًا',
      });
      expect(await aggregate(b.shop.storeId)).toEqual([2, 1]);
      expect(
        await prisma.outboxMessage.count({
          where: { eventType: 'review.submitted', aggregateId: row.id },
        }),
      ).toBe(1);
    });

    it('the database refuses deletion, rewriting history and an edit that keeps none', async () => {
      const row = await reviewOf(done.orderId);
      await expect(prisma.review.delete({ where: { id: row.id } })).rejects.toThrow();
      await expect(
        prisma.review.update({
          where: { id: row.id },
          data: { storeRating: 5, revision: row.revision + 1 },
        }),
      ).rejects.toThrow(/cannot be edited/);
      await expect(
        prisma.review.update({ where: { id: row.id }, data: { customerId: b.courier.userId } }),
      ).rejects.toThrow(/never change/);
      await expect(
        prisma.reviewRevision.updateMany({
          where: { reviewId: row.id },
          data: { storeRating: 1 },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.reviewRevision.deleteMany({ where: { reviewId: row.id } }),
      ).rejects.toThrow();
      // The owner is stopped too (triggers, not only privileges).
      const url = new URL(process.env.MIGRATION_DATABASE_URL!);
      url.search = '';
      const owner = new pg.Client({ connectionString: url.toString() });
      await owner.connect();
      try {
        await expect(owner.query('DELETE FROM reviews WHERE id = $1', [row.id])).rejects.toThrow(
          /never deleted/,
        );
        await expect(owner.query('UPDATE review_revisions SET store_rating = 1')).rejects.toThrow(
          /append-only/,
        );
      } finally {
        await owner.end();
      }
      await expect(
        prisma.storeRatingAggregate.update({
          where: { storeId: b.shop.storeId },
          data: { ratingSum: 99n },
        }),
      ).rejects.toThrow();
    });
  });

  describe('the windows', () => {
    it('refuses a first review after the window and an edit after the edit window', async () => {
      const b = await branch({ editWindowHours: 0 });
      const first = await delivered(b);
      await put(first.customer.auth, first.orderId, { storeRating: 5 }).expect(200);
      const late = await put(first.customer.auth, first.orderId, { storeRating: 1 });
      expect([late.status, late.body.error.code]).toEqual([422, 'REVIEW_EDIT_WINDOW_CLOSED']);
      const state = (await get(first.customer.auth, `/orders/${first.orderId}/review`).expect(200))
        .body.data;
      expect(state).toMatchObject({ canEdit: false, reason: 'REVIEW_EDIT_WINDOW_CLOSED' });
      expect(await aggregate(b.shop.storeId)).toEqual([5, 1]);

      const second = await delivered(b);
      const completedAt = (days: number) =>
        prisma.order.update({
          where: { id: second.orderId },
          data: { closedAt: new Date(Date.now() - days * 86_400_000) },
        });
      await completedAt(15);
      const closed = await put(second.customer.auth, second.orderId, { storeRating: 5 });
      expect([closed.status, closed.body.error.code]).toEqual([422, 'REVIEW_WINDOW_CLOSED']);
      await completedAt(13);
      await put(second.customer.auth, second.orderId, { storeRating: 5 }).expect(200);
    });

    it('takes no review where the market turned reviews off', async () => {
      const b = await branch({ enabled: false, minCountForAverage: 1 });
      const order = await delivered(b);
      const res = await put(order.customer.auth, order.orderId, { storeRating: 5 });
      expect([res.status, res.body.error.code]).toEqual([422, 'REVIEWS_DISABLED']);
      expect((await open(`/stores/${b.shop.storeId}`).expect(200)).body.data.rating).toBeNull();
    });
  });

  describe('concurrency, aggregates and what each audience sees', () => {
    let b: Branch;
    let other: Branch;
    const done: Awaited<ReturnType<typeof delivered>>[] = [];
    const COMMENT = 'comment-visible-to-the-branch';
    let secondBranchId: string;

    beforeAll(async () => {
      b = await branch({ minCountForAverage: 3 });
      other = await branch({ minCountForAverage: 1, publicComments: true });
      for (let i = 0; i < 4; i += 1) done.push(await delivered(b));
    }, 180_000);

    const rating = async () =>
      (await open(`/stores/${b.shop.storeId}`).expect(200)).body.data.rating;

    it('parallel first writes of one order make one review and one event', async () => {
      const [first] = done;
      const attempts = await Promise.all(
        [1, 2, 3, 4, 5].map((n) => put(first!.customer.auth, first!.orderId, { storeRating: n })),
      );
      expect(attempts.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(await prisma.review.count({ where: { orderId: first!.orderId } })).toBe(1);
      const row = await reviewOf(first!.orderId);
      expect(row.revision).toBe(5); // the later ones are edits, each keeping its predecessor
      expect(await prisma.reviewRevision.count({ where: { reviewId: row.id } })).toBe(4);
      expect(await aggregate(b.shop.storeId)).toEqual([row.storeRating, 1]);
      expect(
        await prisma.outboxMessage.count({
          where: { eventType: 'review.submitted', aggregateId: row.id },
        }),
      ).toBe(1);
    });

    it('shows no average below the minimum, then one decimal in the store list and page', async () => {
      const [first, second, third, fourth] = done;
      await put(first!.customer.auth, first!.orderId, { storeRating: 5, comment: COMMENT }).expect(
        200,
      );
      await put(second!.customer.auth, second!.orderId, { storeRating: 4 }).expect(200);
      expect(await rating()).toBeNull();
      await Promise.all([
        put(third!.customer.auth, third!.orderId, { storeRating: 4, courierRating: 1 }).expect(200),
        put(fourth!.customer.auth, fourth!.orderId, { storeRating: 4 }).expect(200),
      ]);
      expect(await aggregate(b.shop.storeId)).toEqual([17, 4]);
      expect(await rating()).toEqual({ average: '4.3', count: 4 }); // 4.25 rounds half up
      const list = await open(
        `/stores?lat=${CRATER.lat}&lng=${CRATER.lng}&marketId=${b.geo.marketId}`,
      ).expect(200);
      expect(list.body.data).toEqual([
        expect.objectContaining({ id: b.shop.storeId, rating: { average: '4.3', count: 4 } }),
      ]);
    });

    it('the public sees the average only, unless the market shows comments, never who', async () => {
      const closed = (await open(`/stores/${b.shop.storeId}/reviews`).expect(200)).body.data;
      expect(closed).toEqual({ rating: { average: '4.3', count: 4 }, comments: [] });

      const order = await delivered(other);
      await put(order.customer.auth, order.orderId, {
        storeRating: 5,
        courierRating: 2,
        comment: 'public words',
      }).expect(200);
      const shown = await open(`/stores/${other.shop.storeId}/reviews`).expect(200);
      expect(shown.body.data).toEqual({
        rating: { average: '5.0', count: 1 },
        comments: [{ comment: 'public words', date: new Date().toISOString().slice(0, 10) }],
      });
      await open(`/stores/${randomUUID()}/reviews`).expect(404);
    });

    it('a branch member reads their branch without customer details or courier ratings', async () => {
      const path = `/merchant/stores/${b.shop.storeId}/reviews`;
      const res = await get(b.shop.owner, path).expect(200);
      expect(res.body.data.rating).toEqual({ average: '4.3', count: 4 });
      expect(res.body.data.items).toHaveLength(4);
      expect(Object.keys(res.body.data.items[0]).sort()).toEqual([
        'comment',
        'createdAt',
        'edited',
        'id',
        'orderId',
        'orderNumber',
        'storeRating',
        'updatedAt',
      ]);
      const text = JSON.stringify(res.body.data);
      expect(text).toContain(COMMENT);
      for (const order of done) {
        expect(text).not.toContain(order.customer.userId);
        expect(text).not.toContain(order.customer.phone);
      }
      expect(text).not.toContain(b.courier.userId);
      const pageOne = (await get(b.shop.owner, `${path}?limit=3`).expect(200)).body.data;
      const pageTwo = (
        await get(b.shop.owner, `${path}?limit=3&cursor=${pageOne.nextCursor}`).expect(200)
      ).body.data;
      expect([pageOne.items.length, pageTwo.items.length, pageTwo.nextCursor]).toEqual([
        3,
        1,
        null,
      ]);

      // Another merchant and a manager of another branch of this one: 404.
      await get(other.shop.owner, path).expect(404);
      secondBranchId = (
        await http()
          .post(`/api/v1/admin/merchants/${b.shop.merchantId}/stores`)
          .set(ops)
          .send({
            name: `Second ${rand()}`,
            kind: 'RESTAURANT',
            cityId: b.geo.cityId,
            addressText: 'Crater, second branch',
            location: CRATER,
            deliveryMode: 'PLATFORM_ONLY',
            prepTimeMinutes: 15,
          })
          .expect(201)
      ).body.data.id as string;
      const email = `member-${rand()}@example.test`;
      const invite = await http()
        .post(`/api/v1/admin/merchants/${b.shop.merchantId}/invitations`)
        .set(ops)
        .send({ email, role: 'MANAGER', storeIds: [secondBranchId] })
        .expect(201);
      await http()
        .post('/api/v1/merchant-invitations/accept')
        .send({ token: invite.body.data.token, password: PASSWORD, displayName: 'Manager' })
        .expect(200);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
        .expect(200);
      const manager = await secondFactor(app, email, login.body.data);
      await get(manager, path).expect(404);
      const own = await get(manager, `/merchant/stores/${secondBranchId}/reviews`).expect(200);
      expect(own.body.data).toEqual({ items: [], nextCursor: null, rating: null });
    });

    it('staff filter every review, with the courier rating, by market, branch, stars and hidden', async () => {
      const list = async (query: string) =>
        (await get(support, `/admin/reviews?${query}`).expect(200)).body.data.items as {
          storeId: string;
          marketId: string;
          courierRating: number | null;
          storeRating: number;
        }[];
      const mine = await list(`marketId=${b.geo.marketId}`);
      expect(mine).toHaveLength(4);
      expect(new Set(mine.map((r) => r.marketId))).toEqual(new Set([b.geo.marketId]));
      expect(mine.filter((r) => r.courierRating === 1)).toHaveLength(1);
      expect(await list(`storeId=${other.shop.storeId}`)).toHaveLength(1);
      expect(await list(`storeId=${b.shop.storeId}&rating=5`)).toHaveLength(1);
      expect(await list(`marketId=${b.geo.marketId}&hidden=true`)).toEqual([]);
      expect(await list(`marketId=${b.geo.marketId}&hidden=false`)).toHaveLength(4);
      await get(support, '/admin/reviews?hidden=yes').expect(400);
      const text = JSON.stringify(mine);
      for (const order of done) expect(text).not.toContain(order.customer.phone);
    });

    it('hiding takes a review out of the average and the lists; restoring brings it back', async () => {
      const row = await reviewOf(done[0]!.orderId);
      await moderate(support, row.id, 'hide', 'x').expect(400);
      await moderate(support, randomUUID(), 'hide', 'Unknown id').expect(404);
      await moderate(support, row.id, 'restore', 'Not hidden').expect(409);
      // Two moderators at once: one hides, the other is told.
      const both = await Promise.all([
        moderate(support, row.id, 'hide', 'Abusive words'),
        moderate(support, row.id, 'hide', 'Abusive words'),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      const hidden = both.find((r) => r.status === 200)!.body.data;
      expect(hidden).toMatchObject({ hiddenByName: STAFF_NAME, hiddenReason: 'Abusive words' });
      expect(await aggregate(b.shop.storeId)).toEqual([12, 3]);
      expect(await rating()).toEqual({ average: '4.0', count: 3 });
      const merchantView = await get(
        b.shop.owner,
        `/merchant/stores/${b.shop.storeId}/reviews`,
      ).expect(200);
      expect(merchantView.body.data.items).toHaveLength(3);
      expect(JSON.stringify(merchantView.body.data)).not.toContain(COMMENT);
      const own = (
        await get(done[0]!.customer.auth, `/orders/${done[0]!.orderId}/review`).expect(200)
      ).body.data;
      expect(own).toMatchObject({ canEdit: false, reason: 'REVIEW_HIDDEN' });
      expect(own.review.hidden).toBe(true);
      expect(JSON.stringify(own)).not.toContain('Abusive words');
      const edit = await put(done[0]!.customer.auth, done[0]!.orderId, { storeRating: 1 });
      expect([edit.status, edit.body.error.code]).toEqual([422, 'REVIEW_HIDDEN']);

      await moderate(support, row.id, 'restore', 'Checked again').expect(200);
      expect(await aggregate(b.shop.storeId)).toEqual([17, 4]);
      expect(
        (
          await prisma.auditLog.findMany({
            where: { resourceType: 'review', resourceId: row.id },
            orderBy: { occurredAt: 'asc' },
          })
        ).map((a) => a.action),
      ).toEqual(['review.hidden', 'review.restored']);
    });

    it('stays exact under parallel edits, hides and restores, and a rebuild agrees', async () => {
      const ids = await Promise.all(done.map(async (o) => (await reviewOf(o.orderId)).id));
      for (let round = 0; round < 3; round += 1) {
        await Promise.all([
          ...done.map((o, i) =>
            put(o.customer.auth, o.orderId, { storeRating: ((round + i) % 5) + 1 }),
          ),
          moderate(support, ids[0]!, 'hide', 'Round of hiding'),
          moderate(support, ids[1]!, 'hide', 'Round of hiding'),
          moderate(support, ids[0]!, 'restore', 'Round of restoring'),
        ]);
        expect(await aggregate(b.shop.storeId)).toEqual(await recomputed(b.shop.storeId));
      }
      const stores = [b.shop.storeId, other.shop.storeId];
      const live = await Promise.all(stores.map(aggregate));
      // A wrong value and a missing row are both repaired.
      await prisma.storeRatingAggregate.update({
        where: { storeId: b.shop.storeId },
        data: { ratingSum: 1n, ratingCount: 1 },
      });
      await prisma.storeRatingAggregate.delete({ where: { storeId: other.shop.storeId } });
      await app.get(RatingAggregateStore).rebuild();
      expect(await Promise.all(stores.map(aggregate))).toEqual(live);
      for (const storeId of stores) {
        expect(await aggregate(storeId)).toEqual(await recomputed(storeId));
      }
    });
  });
});
