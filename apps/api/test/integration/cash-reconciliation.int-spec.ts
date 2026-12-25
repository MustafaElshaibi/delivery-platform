import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CashReconciliationService } from '../../src/modules/delivery/application/cash-reconciliation.service.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import {
  CashPostingsService,
  PaymentsService,
  REVIEW_KINDS,
} from '../../src/modules/payments/payments.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-SETTLEMENT-003 (D-012, D-017b): closing a courier's cash with a remittance shortage, the
 * four-eyes review of shortages (remittance and customer collection), the books-vs-cash view and
 * the daily records, against real PostgreSQL. Development posting rules (no accountant review).
 */
describe('Courier cash reconciliation (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let payments: PaymentsService;
  let postings: CashPostingsService;
  let reconciler: CashReconciliationService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let financeA: Auth;
  let financeB: Auth;
  let financeC: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  /** Own market and shop; one courier who delivers one cash order keeping `kept` (default all). */
  async function delivered(kept?: (due: bigint) => bigint) {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(courier.auth, delivery.id, step).expect(200);
    }
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
    const due = order.payableMinor;
    const collected = kept ? kept(due) : due;
    await act(courier.auth, delivery.id, 'delivered', {
      collectedMinor: collected.toString(),
    }).expect(200);
    return { ...priced, ...placed, courier, due, collected, marketId: priced.geo.marketId };
  }

  /** Close with the held amount Finance sees now (unless the test says otherwise). */
  const close = async (auth: Auth, courierId: string, body: Record<string, unknown>) => {
    const seen =
      body.expectedHeldMinor ??
      (await http().get(`/api/v1/admin/couriers/${courierId}/cash`).set(financeA)).body.data
        ?.heldMinor ??
      '0';
    return http()
      .post(`/api/v1/admin/couriers/${courierId}/cash/close`)
      .set(auth)
      .send({ ...body, expectedHeldMinor: seen });
  };
  const decide = (auth: Auth, id: string, step: string, body: object = {}) =>
    http().post(`/api/v1/admin/cash-discrepancies/${id}/${step}`).set(auth).send(body);

  /** Balance of a platform account in a market (positive = its normal side). */
  async function platformBalance(code: string, marketId: string): Promise<bigint> {
    const account = await prisma.ledgerAccount.findFirst({
      where: { code, ownerType: 'PLATFORM', marketId },
    });
    if (!account) return 0n;
    const sums = await prisma.ledgerEntry.groupBy({
      by: ['direction'],
      where: { accountId: account.id },
      _sum: { amountMinor: true },
    });
    const side = (d: string) => sums.find((s) => s.direction === d)?._sum.amountMinor ?? 0n;
    return account.normalSide === 'DEBIT'
      ? side('DEBIT') - side('CREDIT')
      : side('CREDIT') - side('DEBIT');
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    payments = app.get(PaymentsService);
    postings = app.get(CashPostingsService);
    reconciler = app.get(CashReconciliationService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    financeA = await world.staff('FINANCE');
    financeB = await world.staff('FINANCE');
    financeC = await world.staff('FINANCE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('closing with less cash than held: handover + shortage in suspense; still counts toward the limit', async () => {
    const t = await delivered();
    const id = t.courier.userId;
    const counted = t.due - 20000n;

    const noReason = await close(financeA, id, { countedMinor: counted.toString() });
    expect([noReason.status, noReason.body.error.code]).toEqual([400, 'REASON_REQUIRED']);
    const tooMuch = await close(financeA, id, {
      countedMinor: (t.due + 1n).toString(),
      reason: 'x',
    });
    expect([tooMuch.status, tooMuch.body.error.code]).toEqual([422, 'HANDOVER_EXCEEDS_HELD_CASH']);
    expect((await close(ops, id, { countedMinor: '0', reason: 'Lost' })).status).toBe(403);

    const closed = await close(financeA, id, {
      countedMinor: counted.toString(),
      reason: 'Courier says 200.00 YER fell out of the bag',
    });
    expect(closed.status).toBe(200);
    expect(closed.body.data).toMatchObject({
      heldMinor: '0',
      openShortageMinor: '20000',
      booksMinor: '0',
      // The unresolved shortage is still the courier's custody for the limit (D-012).
      exposureMinor: '20000',
    });
    expect(await payments.cashHeldBy(prisma, id, t.marketId)).toBe(20000n);

    const [d] = (
      await http()
        .get(`/api/v1/admin/cash-discrepancies?marketId=${t.marketId}&status=OPEN`)
        .set(financeB)
        .expect(200)
    ).body.data as { id: string; kind: string; differenceMinor: string; courierName: string }[];
    expect(d).toMatchObject({ kind: 'COURIER_REMITTANCE_SHORTAGE', differenceMinor: '-20000' });
    expect(d!.courierName.length).toBeGreaterThan(0);
    const posting = await prisma.ledgerTransaction.count({
      where: { kind: REVIEW_KINDS.shortage, sourceId: d!.id },
    });
    expect(posting).toBe(1);
    expect(await platformBalance('cash_remittance_suspense', t.marketId)).toBe(20000n);

    // Nothing more to close.
    const again = await close(financeA, id, { countedMinor: '0', reason: 'Again' });
    expect([again.status, again.body.error.code]).toEqual([422, 'NO_CASH_HELD']);

    // Books and cash agree (the shortage left both in the same way).
    const report = (
      await http()
        .get(`/api/v1/admin/cash-reconciliation?marketId=${t.marketId}`)
        .set(financeB)
        .expect(200)
    ).body.data;
    expect(report.dueAfterHours).toBe(24);
    expect(report.rows).toEqual([
      expect.objectContaining({
        courierId: id,
        heldMinor: '0',
        booksMinor: '0',
        differenceMinor: '0',
        openShortageMinor: '20000',
        overdue: false,
      }),
    ]);
  });

  it('four eyes: the proposer cannot approve; another person does, once; the books settle it', async () => {
    const t = await delivered();
    expect(
      (
        await close(financeA, t.courier.userId, {
          countedMinor: (t.due - 10000n).toString(),
          reason: 'Short at the close',
        })
      ).status,
    ).toBe(200);
    const d = await prisma.cashDiscrepancy.findFirstOrThrow({
      where: { courierId: t.courier.userId, kind: 'COURIER_REMITTANCE_SHORTAGE' },
    });

    const empty = await decide(financeA, d.id, 'propose', {
      resolution: 'COURIER_RESPONSIBLE',
      reason: ' ',
    });
    expect([empty.status, empty.body.error.code]).toEqual([400, 'REASON_REQUIRED']);
    expect(
      (await decide(ops, d.id, 'propose', { resolution: 'WRITE_OFF', reason: 'x' })).status,
    ).toBe(403);
    await decide(financeA, d.id, 'propose', {
      resolution: 'COURIER_RESPONSIBLE',
      reason: 'Courier admitted losing it',
    }).expect(200);
    const twice = await decide(financeB, d.id, 'propose', {
      resolution: 'WRITE_OFF',
      reason: 'Write it off instead',
    });
    expect([twice.status, twice.body.error.code]).toEqual([409, 'DISCREPANCY_STATE_CONFLICT']);
    const self = await decide(financeA, d.id, 'approve');
    expect([self.status, self.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);

    // Rejected → open again; a new proposal; two approvers at once: exactly one wins.
    await decide(financeB, d.id, 'reject', { reason: 'Ask the courier first' }).expect(200);
    expect((await prisma.cashDiscrepancy.findUniqueOrThrow({ where: { id: d.id } })).status).toBe(
      'OPEN',
    );
    await decide(financeA, d.id, 'propose', {
      resolution: 'COURIER_RESPONSIBLE',
      reason: 'Courier confirmed in writing',
    }).expect(200);
    const both = await Promise.all([
      decide(financeB, d.id, 'approve'),
      decide(financeC, d.id, 'approve'),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const resolved = await prisma.cashDiscrepancy.findUniqueOrThrow({ where: { id: d.id } });
    expect(resolved).toMatchObject({ status: 'RESOLVED', resolution: 'COURIER_RESPONSIBLE' });
    expect(resolved.resolvedBy).not.toBe(resolved.proposedBy);

    const settled = await prisma.ledgerTransaction.findMany({
      where: { kind: REVIEW_KINDS.resolved, sourceId: d.id },
      include: { entries: { include: { account: true } } },
    });
    expect(settled).toHaveLength(1);
    const lines = Object.fromEntries(
      settled[0]!.entries.map((e) => [`${e.direction} ${e.account.code}`, e.amountMinor]),
    );
    expect(lines).toEqual({
      'DEBIT courier_receivable': 10000n,
      'CREDIT cash_remittance_suspense': 10000n,
    });
    expect(await platformBalance('cash_remittance_suspense', t.marketId)).toBe(0n);
    // Resolved: no longer custody for the limit.
    expect(await payments.cashHeldBy(prisma, t.courier.userId, t.marketId)).toBe(0n);

    // The database keeps the review honest too.
    await expect(
      prisma.$executeRaw`UPDATE cash_discrepancies SET resolution = 'WRITE_OFF' WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/final/);
    const audit = await prisma.auditLog.count({
      where: { resourceType: 'cash_discrepancy', resourceId: d.id },
    });
    expect(audit).toBe(4); // proposed, rejected, proposed, approved
  });

  it('customer collection shortages are written off by review; overpayments are refused', async () => {
    const short = await delivered((due) => due - 5000n);
    const d = await prisma.cashDiscrepancy.findFirstOrThrow({
      where: { courierId: short.courier.userId, kind: 'CUSTOMER_COLLECTION_SHORTAGE' },
    });
    expect(d.marketId).toBe(short.marketId);
    await decide(financeA, d.id, 'propose', {
      resolution: 'WRITE_OFF',
      reason: 'Customer left; amount too small to chase',
    }).expect(200);
    await decide(financeB, d.id, 'approve').expect(200);
    expect(await platformBalance('cash_collection_suspense', short.marketId)).toBe(0n);
    expect(await platformBalance('expense_cash_loss', short.marketId)).toBe(5000n);

    const over = await delivered((due) => due + 3000n);
    const o = await prisma.cashDiscrepancy.findFirstOrThrow({
      where: { courierId: over.courier.userId, kind: 'OVERPAYMENT_KEPT' },
    });
    const refused = await decide(financeA, o.id, 'propose', {
      resolution: 'WRITE_OFF',
      reason: 'Write it off instead',
    });
    expect([refused.status, refused.body.error.code]).toEqual([422, 'DISCREPANCY_NOT_RESOLVABLE']);
  });

  it('a close is refused when the cash changed since Finance looked (nothing is declared short)', async () => {
    const t1 = await delivered();
    const seen = (
      await http().get(`/api/v1/admin/couriers/${t1.courier.userId}/cash`).set(financeA)
    ).body.data.heldMinor as string;
    // The courier hands in part of it meanwhile (another desk).
    await http()
      .post(`/api/v1/admin/couriers/${t1.courier.userId}/cash/handovers`)
      .set(financeB)
      .send({
        paymentIds: [
          (await prisma.payment.findFirstOrThrow({ where: { orderId: t1.orderId } })).id,
        ],
        amountMinor: '10000',
        allowPartlyCoveredOrder: true,
      })
      .expect(200);
    const stale = await close(financeA, t1.courier.userId, {
      countedMinor: '0',
      expectedHeldMinor: seen,
      reason: 'Counted earlier',
    });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'CASH_CHANGED']);
    expect(
      await prisma.cashDiscrepancy.count({
        where: { courierId: t1.courier.userId, kind: 'COURIER_REMITTANCE_SHORTAGE' },
      }),
    ).toBe(0);
  });

  it('the database enforces the review and the shape of a remittance shortage', async () => {
    const t1 = await delivered((due) => due - 1000n);
    const d = await prisma.cashDiscrepancy.findFirstOrThrow({
      where: { courierId: t1.courier.userId, kind: 'CUSTOMER_COLLECTION_SHORTAGE' },
    });
    const finance = await prisma.user.findFirstOrThrow({
      where: { roles: { some: { role: 'FINANCE' } } },
    });
    const base = {
      courierId: t1.courier.userId,
      marketId: t1.marketId,
      currency: 'YER',
      kind: 'COURIER_REMITTANCE_SHORTAGE' as const,
      expectedMinor: 1000n,
      collectedMinor: 0n,
      differenceMinor: -1000n,
    };
    // A remittance shortage needs a reason and who recorded it, and has no payment.
    await expect(prisma.cashDiscrepancy.create({ data: base })).rejects.toThrow(
      /cash_discrepancies_remittance_check/,
    );
    await expect(
      prisma.cashDiscrepancy.create({
        data: { ...base, note: 'Lost', recordedBy: finance.id, paymentId: d.paymentId },
      }),
    ).rejects.toThrow(/cash_discrepancies_source_check/);
    // What was recorded cannot change.
    await expect(
      prisma.$executeRaw`UPDATE cash_discrepancies SET difference_minor = -1 WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/cannot change/);
    // The approver is never the proposer.
    await decide(financeA, d.id, 'propose', {
      resolution: 'WRITE_OFF',
      reason: 'Too small',
    }).expect(200);
    await expect(
      prisma.$executeRaw`UPDATE cash_discrepancies SET status = 'RESOLVED', resolution = proposed_resolution, resolved_by = proposed_by, resolved_at = now() WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/cash_discrepancies_review_check/);
    // A proposal without a reason is not a proposal.
    await expect(
      prisma.$executeRaw`UPDATE cash_discrepancies SET proposal_reason = NULL WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/cash_discrepancies_review_check/);
  });

  it('a shortage whose payment was never in the books is refused at approval', async () => {
    const t = await delivered();
    // A cash obligation that was never collected nor posted: create a second order's payment.
    const placed = await orders.placeOrder(t.shop, t.productId);
    const pay = await prisma.payment.findFirstOrThrow({ where: { orderId: placed.orderId } });
    const legacy = await prisma.cashDiscrepancy.create({
      data: {
        paymentId: pay.id,
        courierId: t.courier.userId,
        marketId: t.marketId,
        currency: 'YER',
        kind: 'CUSTOMER_COLLECTION_SHORTAGE',
        expectedMinor: 1000n,
        collectedMinor: 900n,
        differenceMinor: -100n,
      },
    });
    await decide(financeA, legacy.id, 'propose', { resolution: 'WRITE_OFF', reason: 'Old' }).expect(
      200,
    );
    const refused = await decide(financeB, legacy.id, 'approve');
    expect([refused.status, refused.body.error.code]).toEqual([422, 'DISCREPANCY_NOT_IN_BOOKS']);
    expect(
      (await prisma.cashDiscrepancy.findUniqueOrThrow({ where: { id: legacy.id } })).status,
    ).toBe('PROPOSED');
  });

  it('the daily run writes each local day once, flags overdue cash, and never posts', async () => {
    const t = await delivered();
    const id = t.courier.userId;
    const ledgerBefore = await prisma.ledgerTransaction.count();
    const now = new Date(Date.now() + 2 * 86_400_000); // two days later: the cash is overdue
    const first = await reconciler.runDaily(now);
    expect(first.written).toBeGreaterThanOrEqual(1);
    const second = await reconciler.runDaily(now);
    expect(second.written).toBe(0);
    const rows = await prisma.courierCashReconciliation.findMany({
      where: { courierId: id, marketId: t.marketId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      timezone: 'Asia/Aden',
      heldMinor: t.due,
      booksMinor: t.due,
      openShortageMinor: 0n,
      dueAfterHours: 24,
      overdue: true,
    });
    expect(await prisma.ledgerTransaction.count()).toBe(ledgerBefore);
    const date = rows[0]!.businessDate.toISOString().slice(0, 10);
    const day = (
      await http()
        .get(`/api/v1/admin/cash-reconciliation/days?marketId=${t.marketId}&date=${date}`)
        .set(financeA)
        .expect(200)
    ).body.data;
    expect(day).toEqual([expect.objectContaining({ courierId: id, overdue: true })]);

    // A longer allowance for this market: the live view is no longer overdue.
    await http()
      .put(`/api/v1/admin/policies/courier.cash_remittance/scopes/MARKET?subjectId=${t.marketId}`)
      .set(financeA)
      .send({ value: { dueAfterHours: 168 }, reason: 'Weekly hand-in', expectedRevision: 0 })
      .expect(200);
    const report = await reconciler.report(t.marketId, now);
    expect(report.dueAfterHours).toBe(168);
    expect(report.rows[0]?.overdue).toBe(false);

    await expect(
      prisma.$executeRaw`UPDATE courier_cash_reconciliations SET overdue = false WHERE courier_id = ${id}::uuid`,
    ).rejects.toThrow(/append-only|permission denied/);
    expect(await postings.courierCashInBooks(id, t.marketId, 'YER')).toBe(t.due);
  });
});
