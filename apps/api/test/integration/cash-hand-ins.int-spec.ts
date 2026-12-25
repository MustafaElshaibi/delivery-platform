import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import {
  CashHandInService,
  CashPostingsService,
  CashReviewService,
  PaymentsService,
} from '../../src/modules/payments/payments.public.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { withOwner } from '../helpers/outgoing-money.js';

/**
 * T-SETTLEMENT-009 part 1 (D-012, D-074): cash handed in order by order, the numbered receipt, the
 * courier's answer and the review of a dispute, against real PostgreSQL. After every step the sum
 * of what is not covered yet equals the cash in hand of `cashSummary`.
 */
describe('Courier cash hand-ins by order (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let payments: PaymentsService;
  let handIns: CashHandInService;
  let review: CashReviewService;
  let postings: CashPostingsService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let financeA: Auth;
  let financeB: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  type Shop = Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  type Courier = Awaited<ReturnType<ReturnType<typeof marketplace>['courier']>>;
  interface Delivered {
    orderId: string;
    paymentId: string;
    due: bigint;
  }

  /** One cash order delivered by this courier, the only one online in the shop's city. */
  async function deliver(shop: Shop, courier: Courier): Promise<Delivered> {
    return (await depart(shop, courier))();
  }

  /** The order up to the door: calling the result collects the cash (one request). */
  async function depart(shop: Shop, courier: Courier): Promise<() => Promise<Delivered>> {
    const { orderId } = await orders.placeOrder(shop.shop, shop.productId);
    await orders.merchant(shop.shop.owner, orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, courierId: courier.userId, status: 'PENDING' },
    });
    const post = (path: string, body: object = {}) =>
      http()
        .post(`/api/v1/courier/${path}`)
        .set(courier.auth)
        .set('Idempotency-Key', key())
        .send(body)
        .expect(200);
    await post(`offers/${offer.id}/accept`);
    await orders.merchant(shop.shop.owner, orderId, 'start-preparing').expect(200);
    await orders.merchant(shop.shop.owner, orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await post(`deliveries/${delivery.id}/${step}`);
    }
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    return async () => {
      await post(`deliveries/${delivery.id}/delivered`, {
        collectedMinor: order.payableMinor.toString(),
      });
      const payment = await prisma.payment.findFirstOrThrow({ where: { orderId } });
      return { orderId, paymentId: payment.id, due: order.payableMinor };
    };
  }

  /**
   * The transaction, with `before` committed elsewhere just ahead of the first read of the open
   * orders: what a delivery can do, because it does not take the courier's lock.
   */
  function interleaved(tx: TransactionClient, before: () => Promise<unknown>): TransactionClient {
    let done = false;
    return new Proxy(tx, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (property !== '$queryRaw') return value;
        return async (query: TemplateStringsArray, ...values: unknown[]) => {
          if (!done && query.join('').includes('courier_cash_coverage')) {
            done = true;
            await before();
          }
          return (value as typeof tx.$queryRaw).call(target, query, ...values);
        };
      },
    });
  }

  async function setup(count: number) {
    const shop = await orders.pricedShop(ops);
    const courier = await world.courier(ops, shop.geo.cityId, { online: true, location: near });
    const delivered: Delivered[] = [];
    for (let i = 0; i < count; i += 1) delivered.push(await deliver(shop, courier));
    return { shop, courier, delivered, marketId: shop.geo.marketId, id: courier.userId };
  }

  const url = (courierId: string) => `/api/v1/admin/couriers/${courierId}/cash`;
  const handIn = (auth: Auth, courierId: string, chosen: Delivered[], extra: object = {}) =>
    http()
      .post(`${url(courierId)}/handovers`)
      .set(auth)
      .send({
        paymentIds: chosen.map((d) => d.paymentId),
        amountMinor: sum(chosen).toString(),
        ...extra,
      });
  const sum = (list: Delivered[]) => list.reduce((s, d) => s + d.due, 0n);
  const view = async (courierId: string) =>
    (await http().get(url(courierId)).set(financeA).expect(200)).body.data;
  const answer = (auth: Auth, id: string, body: object, k = key()) =>
    http()
      .post(`/api/v1/courier/cash/hand-ins/${id}/answer`)
      .set(auth)
      .set('Idempotency-Key', k)
      .send(body);

  /** What is not covered equals the cash in hand, which equals the books. */
  async function invariant(courierId: string, marketId: string): Promise<bigint> {
    const open = await handIns.openOrders(courierId, marketId);
    const held = (await payments.cashSummary(prisma, courierId, marketId)).heldMinor;
    expect(open.reduce((s, o) => s + o.openMinor, 0n)).toBe(held);
    expect(await postings.courierCashInBooks(courierId, marketId, 'YER')).toBe(held);
    return held;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    payments = app.get(PaymentsService);
    handIns = app.get(CashHandInService);
    review = app.get(CashReviewService);
    postings = app.get(CashPostingsService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    financeA = await world.staff('FINANCE');
    financeB = await world.staff('FINANCE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('hands in chosen orders: numbered receipt, the rest stays open and old, the courier is told', async () => {
    const t = await setup(3);
    const [first, second, third] = t.delivered as [Delivered, Delivered, Delivered];
    await invariant(t.id, t.marketId);
    const before = await view(t.id);
    expect(before.openOrderCount).toBe(3);
    expect(before.openOrders.map((o: { orderId: string }) => o.orderId)).toEqual(
      t.delivered.map((d) => d.orderId),
    );

    // The middle and the newest: the oldest order stays, and so does its age.
    const done = await handIn(financeA, t.id, [second, third], { note: 'Desk 2' }).expect(200);
    expect(await invariant(t.id, t.marketId)).toBe(first.due);
    const row = done.body.data.handovers[0];
    expect(row).toMatchObject({
      id: done.body.data.recordedHandInId,
      amountMinor: (second.due + third.due).toString(),
      orderCount: 2,
      answer: null,
      answerRequested: true,
    });
    expect(row.receiptNumber).toMatch(/^CR-\d{6,}$/);
    const figures = await review.figures(prisma, t.id, t.marketId);
    const oldest = await prisma.payment.findUniqueOrThrow({ where: { id: first.paymentId } });
    expect(figures.oldestHeldAt).toEqual(oldest.collectedAt);

    const posted = await prisma.ledgerTransaction.findMany({
      where: { sourceId: row.id },
      include: { entries: true },
    });
    expect(posted).toHaveLength(1);
    expect(posted[0]!.entries.map((e) => e.amountMinor)).toEqual([
      second.due + third.due,
      second.due + third.due,
    ]);
    const event = await prisma.outboxMessage.findFirstOrThrow({
      where: { eventType: 'payment.cash_handed_in', aggregateId: row.id },
    });
    expect(event.payload).toEqual({ handoverId: row.id, courierId: t.id });

    const receipt = (
      await http()
        .get(`${url(t.id)}/handovers/${row.id}`)
        .set(financeB)
        .expect(200)
    ).body.data;
    expect(receipt).toMatchObject({
      receiptNumber: row.receiptNumber,
      courierId: t.id,
      note: 'Desk 2',
      answer: null,
      review: null,
    });
    expect(receipt.orders.map((o: { orderId: string }) => o.orderId)).toEqual([
      second.orderId,
      third.orderId,
    ]);
    expect(receipt.receivedByName.length).toBeGreaterThan(0);

    // Numbers only go up.
    const next = await handIn(financeA, t.id, [first]).expect(200);
    expect(Number(next.body.data.handovers[0].receiptNumber.slice(3))).toBeGreaterThan(
      Number(row.receiptNumber.slice(3)),
    );
    expect(await invariant(t.id, t.marketId)).toBe(0n);
  });

  it('refuses a wrong amount, foreign or covered orders and a self-recorded hand-in', async () => {
    const t = await setup(2);
    const other = await setup(1);
    const [first, second] = t.delivered as [Delivered, Delivered];

    const code = async (res: Promise<{ status: number; body: { error?: { code: string } } }>) => {
      const r = await res;
      return [r.status, r.body.error?.code];
    };
    const wrong = (amount: bigint, extra: object = {}) =>
      code(handIn(financeA, t.id, [first, second], { amountMinor: amount.toString(), ...extra }));
    expect(await wrong(first.due + second.due - 1n)).toEqual([422, 'HANDOVER_AMOUNT_MISMATCH']);
    // A partly covered order is only the newest one, and only when asked for.
    expect(await wrong(first.due - 1n, { allowPartlyCoveredOrder: true })).toEqual([
      422,
      'HANDOVER_AMOUNT_MISMATCH',
    ]);
    expect(await wrong(first.due + second.due + 1n)).toEqual([422, 'HANDOVER_EXCEEDS_HELD_CASH']);
    expect(await code(handIn(financeA, t.id, other.delivered))).toEqual([
      422,
      'CASH_ORDER_NOT_ELIGIBLE',
    ]);
    for (const body of [
      { paymentIds: [], amountMinor: '1' },
      { paymentIds: [first.paymentId, first.paymentId], amountMinor: '1' },
      { amountMinor: first.due.toString() },
    ]) {
      const res = await http()
        .post(`${url(t.id)}/handovers`)
        .set(financeA)
        .send(body);
      expect(res.status).toBe(400);
    }
    await handIn(financeA, t.id, [first]).expect(200);
    expect(await code(handIn(financeA, t.id, [first]))).toEqual([
      409,
      'CASH_ORDER_ALREADY_COVERED',
    ]);

    // The courier can never record their own cash, whatever their roles.
    await expect(
      prisma.$transaction((tx) =>
        payments.recordHandover(
          {
            courierId: t.id,
            marketId: t.marketId,
            currency: 'YER',
            amountMinor: second.due,
            paymentIds: [second.paymentId],
            note: null,
            receivedBy: t.id,
          },
          tx,
        ),
      ),
    ).rejects.toMatchObject({ code: 'HANDOVER_SELF_RECORD' });
    expect(await invariant(t.id, t.marketId)).toBe(second.due);
  });

  it('two people record the same order at once: one wins, the other is told', async () => {
    const t = await setup(1);
    const results = await Promise.all([
      handIn(financeA, t.id, t.delivered),
      handIn(financeB, t.id, t.delivered),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe(
      'CASH_ORDER_ALREADY_COVERED',
    );
    expect(await prisma.courierCashHandover.count({ where: { courierId: t.id } })).toBe(1);
    expect(await invariant(t.id, t.marketId)).toBe(0n);
  });

  it('a hand-in while a new delivery is collected keeps the invariant', async () => {
    const t = await setup(1);
    const [, next] = await Promise.all([
      handIn(financeA, t.id, t.delivered).expect(200),
      deliver(t.shop, t.courier),
    ]);
    expect(await invariant(t.id, t.marketId)).toBe(next.due);
  });

  it('closing covers the chosen orders first, then the oldest; the shortage names its orders', async () => {
    const t = await setup(3);
    const [first, second, third] = t.delivered as [Delivered, Delivered, Delivered];
    const held = sum(t.delivered);
    // Counted: all of the third (chosen) and all but 100 of the first (oldest).
    const counted = third.due + first.due - 100n;
    const closed = await http()
      .post(`${url(t.id)}/close`)
      .set(financeA)
      .send({
        countedMinor: counted.toString(),
        expectedHeldMinor: held.toString(),
        paymentIds: [third.paymentId],
        reason: 'Part of the money is missing',
      })
      .expect(200);
    expect(await invariant(t.id, t.marketId)).toBe(0n);
    const receipt = await handIns.get(closed.body.data.recordedHandInId);
    expect(receipt.orders.map((o) => [o.orderId, o.amountMinor])).toEqual([
      [first.orderId, first.due - 100n],
      [third.orderId, third.due],
    ]);
    const [shortage] = (
      await http()
        .get(`/api/v1/admin/cash-discrepancies?marketId=${t.marketId}&courierId=${t.id}`)
        .set(financeB)
        .expect(200)
    ).body.data;
    expect(shortage.orders.map((o: Record<string, string>) => [o.orderId, o.amountMinor])).toEqual([
      [first.orderId, '100'],
      [second.orderId, second.due.toString()],
    ]);
    const mine = (await http().get('/api/v1/courier/cash').set(t.courier.auth).expect(200)).body
      .data;
    expect(mine.openShortages).toEqual([
      expect.objectContaining({ amountMinor: (second.due + 100n).toString() }),
    ]);

    // Nothing counted: the whole amount is short, with its orders.
    const lost = await setup(1);
    await http()
      .post(`${url(lost.id)}/close`)
      .set(financeA)
      .send({
        countedMinor: '0',
        expectedHeldMinor: sum(lost.delivered).toString(),
        reason: 'Lost',
      })
      .expect(200);
    expect(await invariant(lost.id, lost.marketId)).toBe(0n);
  });

  it('the courier sees only their own cash and answers once', async () => {
    const t = await setup(3);
    const other = await setup(1);
    const [first, second, third] = t.delivered as [Delivered, Delivered, Delivered];
    const a = (await handIn(financeA, t.id, [first]).expect(200)).body.data.recordedHandInId;
    const b = (await handIn(financeA, t.id, [second]).expect(200)).body.data.recordedHandInId;

    const mine = (await http().get('/api/v1/courier/cash').set(t.courier.auth).expect(200)).body
      .data;
    expect(mine).toMatchObject({
      kind: 'PLATFORM',
      currency: 'YER',
      heldMinor: third.due.toString(),
      openOrderCount: 1,
      openOrders: [{ orderId: third.orderId, openMinor: third.due.toString() }],
      openShortages: [],
    });
    expect(mine.awaitingAnswer.map((h: { id: string }) => h.id)).toEqual([a, b]);
    expect(JSON.stringify(mine)).not.toContain(other.delivered[0]!.orderId);

    const page = await http()
      .get('/api/v1/courier/cash/hand-ins?limit=1')
      .set(t.courier.auth)
      .expect(200);
    expect(page.body.data.map((h: { id: string }) => h.id)).toEqual([b]);
    const rest = await http()
      .get(`/api/v1/courier/cash/hand-ins?limit=1&cursor=${page.body.meta.nextCursor}`)
      .set(t.courier.auth)
      .expect(200);
    expect(rest.body.data.map((h: { id: string }) => h.id)).toEqual([a]);
    const foreignCursor = await http()
      .get(`/api/v1/courier/cash/hand-ins?cursor=${a}`)
      .set(other.courier.auth);
    expect(foreignCursor.body.error.code).toBe('INVALID_CURSOR');

    // Another courier's hand-in does not exist.
    const foreign = await answer(other.courier.auth, a, { answer: 'CONFIRMED' });
    expect([foreign.status, foreign.body.error.code]).toEqual([404, 'HAND_IN_NOT_FOUND']);
    const noKey = await http()
      .post(`/api/v1/courier/cash/hand-ins/${a}/answer`)
      .set(t.courier.auth)
      .send({ answer: 'CONFIRMED' });
    expect(noKey.status).toBe(400);

    const k = key();
    const confirmed = await answer(t.courier.auth, a, { answer: 'CONFIRMED' }, k).expect(200);
    const replay = await answer(t.courier.auth, a, { answer: 'CONFIRMED' }, k).expect(200);
    expect(replay.body.data).toEqual(confirmed.body.data);
    const again = await answer(t.courier.auth, a, {
      answer: 'DISPUTED',
      claimedMinor: '1',
      note: 'Changed my mind',
    });
    expect([again.status, again.body.error.code]).toEqual([409, 'HAND_IN_ALREADY_ANSWERED']);

    const refuse = async (body: object) => {
      const r = await answer(t.courier.auth, b, body);
      return r.body.error.code;
    };
    expect(await refuse({ answer: 'DISPUTED', note: 'Too little' })).toBe('INVALID_AMOUNT');
    expect(await refuse({ answer: 'DISPUTED', claimedMinor: '1' })).toBe('REASON_REQUIRED');
    expect(
      await refuse({ answer: 'DISPUTED', claimedMinor: second.due.toString(), note: 'Same' }),
    ).toBe('DISPUTE_AMOUNT_MATCHES');
    // Two different answers at once: exactly one is kept.
    const race = await Promise.all([
      answer(t.courier.auth, b, {
        answer: 'DISPUTED',
        claimedMinor: (second.due + 500n).toString(),
        note: 'I gave more than that',
      }),
      answer(t.courier.auth, b, {
        answer: 'DISPUTED',
        claimedMinor: (second.due + 700n).toString(),
        note: 'I gave even more',
      }),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await invariant(t.id, t.marketId)).toBe(third.due);
  });

  it('a second person reviews a dispute once; no money moves', async () => {
    const t = await setup(2);
    const [first, second] = t.delivered as [Delivered, Delivered];
    const disputed = (await handIn(financeA, t.id, [first]).expect(200)).body.data.recordedHandInId;
    const waiting = (await handIn(financeA, t.id, [second]).expect(200)).body.data.recordedHandInId;
    const note = 'Spoke with the courier and the desk';
    const mark = (auth: Auth, id: string, body: object = { note }) =>
      http().post(`/api/v1/admin/cash-hand-ins/${id}/review`).set(auth).send(body);
    const early = await mark(financeB, waiting);
    expect([early.status, early.body.error.code]).toEqual([422, 'HAND_IN_NOT_DISPUTED']);
    await answer(t.courier.auth, disputed, {
      answer: 'DISPUTED',
      claimedMinor: (first.due + 1000n).toString(),
      note: 'I gave a thousand more',
    }).expect(200);

    const ledger = await prisma.ledgerTransaction.count();
    const self = await mark(financeA, disputed);
    expect([self.status, self.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    expect((await mark(ops, disputed)).status).toBe(403);
    expect((await mark(financeB, disputed, { note: ' ' })).body.error.code).toBe('REASON_REQUIRED');

    const attention = async () =>
      (
        await http()
          .get(`/api/v1/admin/cash-hand-ins/attention?marketId=${t.marketId}`)
          .set(financeB)
          .expect(200)
      ).body.data;
    // Unanswered for less than the policy's hours is not listed yet.
    expect((await attention()).rows.map((r: { id: string }) => r.id)).toEqual([disputed]);
    const later = await handIns.needingAttention(t.marketId, new Date(Date.now() + 60_000));
    expect(later.map((r) => r.id)).toEqual([disputed, waiting]);

    const reviewed = await mark(financeB, disputed).expect(200);
    expect(reviewed.body.data.review).toMatchObject({ note });
    const twice = await mark(financeB, disputed);
    expect([twice.status, twice.body.error.code]).toEqual([409, 'HAND_IN_ALREADY_REVIEWED']);
    expect((await attention()).rows[0]).toMatchObject({ id: disputed, review: { note } });
    expect(await prisma.ledgerTransaction.count()).toBe(ledger);
    expect(
      await prisma.auditLog.count({
        where: { action: 'courier.cash_dispute_reviewed', resourceId: disputed },
      }),
    ).toBe(1);
    const mine = (await http().get('/api/v1/courier/cash/hand-ins').set(t.courier.auth)).body.data;
    expect(JSON.stringify(mine)).not.toContain(note);
    expect(await invariant(t.id, t.marketId)).toBe(0n);
  });

  it('cash collected while a close or a hand-in is being recorded is refused clearly', async () => {
    const t = await setup(1);
    const [first] = t.delivered as [Delivered];
    const input = {
      courierId: t.id,
      marketId: t.marketId,
      currency: 'YER',
    };
    const collect = await depart(t.shop, t.courier);
    let second: Delivered | undefined;
    // `figures` reads the old orders, then the delivery commits, then the split reads again.
    let reads = 0;
    const close = prisma.$transaction(
      (tx) => {
        const late = interleaved(tx, async () => {
          second = await collect();
        });
        const skipFirst = new Proxy(tx, {
          get(target, property) {
            if (property !== '$queryRaw') return Reflect.get(target, property) as unknown;
            return (query: TemplateStringsArray, ...values: unknown[]) => {
              const open = query.join('').includes('courier_cash_coverage');
              if (open) reads += 1;
              return (open && reads === 2 ? late : target).$queryRaw(query, ...values);
            };
          },
        });
        return review.closeRemittance(skipFirst, {
          ...input,
          countedMinor: first.due - 100n,
          expectedHeldMinor: first.due,
          reason: 'Short by one',
          actorId: randomUUID(),
        });
      },
      { timeout: 30_000 },
    );
    await expect(close).rejects.toMatchObject({ code: 'CASH_CHANGED' });
    expect(await invariant(t.id, t.marketId)).toBe(first.due + second!.due);

    // A hand-in of the older orders goes through, and reports what is really left.
    const third = await depart(t.shop, t.courier);
    let added: Delivered | undefined;
    const recorded = await prisma.$transaction(
      (tx) =>
        payments.recordHandover(
          {
            ...input,
            amountMinor: first.due,
            paymentIds: [first.paymentId],
            note: null,
            receivedBy: randomUUID(),
          },
          interleaved(tx, async () => {
            added = await third();
          }),
        ),
      { timeout: 30_000 },
    );
    expect(recorded.heldMinor).toBe(second!.due + added!.due);
    expect(await invariant(t.id, t.marketId)).toBe(second!.due + added!.due);
  });

  it('lists the newest twenty reviewed disputes, newest first', async () => {
    const t = await setup(1);
    const [only] = t.delivered as [Delivered];
    const reviewed: string[] = [];
    for (let i = 0; i < 21; i += 1) {
      const id = (
        await handIn(financeA, t.id, [only], {
          amountMinor: '1',
          allowPartlyCoveredOrder: true,
        }).expect(200)
      ).body.data.recordedHandInId as string;
      await answer(t.courier.auth, id, {
        answer: 'DISPUTED',
        claimedMinor: '2',
        note: 'Gave two',
      }).expect(200);
      await http()
        .post(`/api/v1/admin/cash-hand-ins/${id}/review`)
        .set(financeB)
        .send({ note: 'Checked' })
        .expect(200);
      reviewed.push(id);
    }
    const rows = await handIns.needingAttention(t.marketId, new Date(0));
    expect(rows.map((r) => r.id)).toEqual(reviewed.slice(1).reverse());
  });

  it('the database keeps coverage, answers and receipts honest', async () => {
    const t = await setup(2);
    const [first, second] = t.delivered as [Delivered, Delivered];
    const recorded = (await handIn(financeA, t.id, [first]).expect(200)).body.data.recordedHandInId;
    const base = {
      courierId: t.id,
      marketId: t.marketId,
      currency: 'YER',
    };
    const desk = (await prisma.courierCashHandover.findUniqueOrThrow({ where: { id: recorded } }))
      .receivedBy;
    const write = (amount: bigint, coverage: { paymentId: string; amountMinor: bigint }[]) =>
      prisma.$transaction(async (tx) => {
        const row = await tx.courierCashHandover.create({
          data: { ...base, amountMinor: amount, receivedBy: desk },
        });
        await payments.writeCoverage(tx, base, { handoverId: row.id }, coverage);
      });
    // Beyond what was collected (the first order is already covered).
    await expect(write(1n, [{ paymentId: first.paymentId, amountMinor: 1n }])).rejects.toThrow(
      /beyond what was collected/,
    );
    await expect(
      write(second.due + 1n, [{ paymentId: second.paymentId, amountMinor: second.due + 1n }]),
    ).rejects.toThrow(/beyond what was collected/);
    // A hand-in that covers less than its amount, or nothing, never commits.
    await expect(write(10n, [{ paymentId: second.paymentId, amountMinor: 9n }])).rejects.toThrow(
      /does not equal/,
    );
    await expect(write(10n, [])).rejects.toThrow(/does not equal/);
    // Another courier's source.
    const other = await setup(1);
    await expect(
      prisma.courierCashCoverage.create({
        data: {
          ...base,
          handoverId: recorded,
          paymentId: other.delivered[0]!.paymentId,
          amountMinor: 1n,
        },
      }),
    ).rejects.toThrow(/collected platform cash/);

    // The runtime role may not change or delete; the triggers stop the owner too.
    for (const table of [
      'courier_cash_coverage',
      'courier_cash_handover_answers',
      'courier_cash_dispute_reviews',
    ]) {
      await expect(prisma.$executeRawUnsafe(`DELETE FROM ${table}`)).rejects.toThrow(
        /permission denied/,
      );
    }
    await answer(t.courier.auth, recorded, {
      answer: 'DISPUTED',
      claimedMinor: '1',
      note: 'Wrong amount',
    }).expect(200);
    await http()
      .post(`/api/v1/admin/cash-hand-ins/${recorded}/review`)
      .set(financeB)
      .send({ note: 'Looked at it' })
      .expect(200);
    await withOwner(async (db) => {
      for (const sql of [
        `UPDATE courier_cash_coverage SET amount_minor = 1 WHERE handover_id = '${recorded}'`,
        `DELETE FROM courier_cash_coverage WHERE handover_id = '${recorded}'`,
        `UPDATE courier_cash_handover_answers SET answer = 'CONFIRMED' WHERE handover_id = '${recorded}'`,
        `DELETE FROM courier_cash_handover_answers WHERE handover_id = '${recorded}'`,
        `UPDATE courier_cash_dispute_reviews SET note = 'x y z' WHERE handover_id = '${recorded}'`,
        `TRUNCATE courier_cash_coverage`,
      ]) {
        await expect(db.query(sql)).rejects.toThrow(/append-only/);
      }
      await expect(
        db.query(
          `UPDATE payments SET collected_by = '${other.id}' WHERE id = '${second.paymentId}'`,
        ),
      ).rejects.toThrow(/who holds collected cash is final/);
      await expect(
        db.query(
          `INSERT INTO courier_cash_handovers (id, courier_id, market_id, currency, amount_minor, received_by, receipt_number)
           VALUES ('${randomUUID()}', '${t.id}', '${t.marketId}', 'YER', 1, '${desk}', 1)`,
        ),
      ).rejects.toThrow(/receipt_number/);
    });
    expect(await invariant(t.id, t.marketId)).toBe(second.due);
  });

  it('the migration backfills old hand-ins and shortages, oldest cash first', async () => {
    const t = await setup(3);
    const [first, second, third] = t.delivered as [Delivered, Delivered, Delivered];
    const desk = (
      await prisma.user.findFirstOrThrow({
        where: { roles: { some: { role: 'FINANCE' } } },
      })
    ).id;
    const migration = readFileSync(
      resolve(
        import.meta.dirname,
        '../../prisma/migrations/20270205100000_cash_hand_in_by_order/migration.sql',
      ),
      'utf8',
    );
    const backfill = migration.split('-- BACKFILL START')[1]!.split('-- BACKFILL END')[0]!;

    // As before this task: two hand-ins and a shortage with no coverage.
    const one = randomUUID();
    const two = randomUUID();
    const short = randomUUID();
    const oneAmount = first.due + 100n; // all of the first order and part of the second
    const twoAmount = second.due; // more than what is left of the second: spills into the third
    const shortAmount = 50n;
    const row = (db: pg.Client, id: string, amount: bigint, at: string) =>
      db.query(
        `INSERT INTO courier_cash_handovers (id, courier_id, market_id, currency, amount_minor, received_by, created_at)
         VALUES ($1, $2, $3, 'YER', $4, $5, now() + $6::interval)`,
        [id, t.id, t.marketId, amount.toString(), desk, at],
      );
    await withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query(
        'ALTER TABLE courier_cash_handovers DISABLE TRIGGER courier_cash_handovers_covered',
      );
      await db.query('ALTER TABLE cash_discrepancies DISABLE TRIGGER cash_discrepancies_covered');
      await row(db, one, oneAmount, '1 second');
      await db.query(
        `INSERT INTO cash_discrepancies (id, kind, courier_id, market_id, currency, expected_minor,
           collected_minor, difference_minor, note, recorded_by, created_at)
         VALUES ($1, 'COURIER_REMITTANCE_SHORTAGE', $2, $3, 'YER', $4, 0, $5, 'Lost', $6,
           now() + interval '2 seconds')`,
        [short, t.id, t.marketId, shortAmount.toString(), (-shortAmount).toString(), desk],
      );
      await row(db, two, twoAmount, '3 seconds');
      await db.query(backfill);
      await db.query('COMMIT');
      await db.query(
        'ALTER TABLE courier_cash_handovers ENABLE TRIGGER courier_cash_handovers_covered',
      );
      await db.query('ALTER TABLE cash_discrepancies ENABLE TRIGGER cash_discrepancies_covered');
    });

    const covered = await prisma.courierCashCoverage.findMany({ where: { courierId: t.id } });
    const of = (source: string) =>
      new Map(
        covered
          .filter((c) => (c.handoverId ?? c.discrepancyId) === source)
          .map((c) => [c.paymentId, c.amountMinor]),
      );
    expect(of(one)).toEqual(
      new Map([
        [first.paymentId, first.due],
        [second.paymentId, 100n],
      ]),
    );
    expect(of(short)).toEqual(new Map([[second.paymentId, shortAmount]]));
    // The second hand-in: what is left of the second order, then into the third.
    const left = second.due - 100n - shortAmount;
    expect(of(two)).toEqual(
      new Map([
        [second.paymentId, left],
        [third.paymentId, twoAmount - left],
      ]),
    );
    const open = await handIns.openOrders(t.id, t.marketId);
    const held = (await payments.cashSummary(prisma, t.id, t.marketId)).heldMinor;
    expect(open.reduce((s, o) => s + o.openMinor, 0n)).toBe(held);
    expect(held).toBe(sum(t.delivered) - oneAmount - twoAmount - shortAmount);
  });
});
