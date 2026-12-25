import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { RefundsService } from '../../src/modules/payments/application/refunds.service.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER } from '../helpers/marketplace.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-PAYMENT-004 S7 (ADR-0036 §6.4, D-012, D-043): cash refunds of the overpayment a courier kept,
 * against real PostgreSQL. The refund row is the liability; a disbursement recorded by one person
 * and confirmed by another pays it. Development posting rules (no accountant review).
 */
describe('Cash refunds (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let w: OnlineWorld;
  let orders: ReturnType<typeof ordering>;
  let support: Auth;
  let financeA: Auth;
  let financeB: Auth;
  let superAdmin: Auth;
  const http = () => w.world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  /** Not a multiple of the market's cash increment (100), so a handover rounds up. */
  const OVER = 9950n;

  const post = (auth: Auth, path: string, body: object, idem = key()) =>
    http().post(`/api/v1${path}`).set(auth).set('Idempotency-Key', idem).send(body);
  const userId = async (auth: Auth) =>
    (await http().get('/api/v1/me').set(auth).expect(200)).body.data.id as string;

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    post(auth, `/courier/deliveries/${deliveryId}/${action}`, body);

  /** Own market and shop; one cash order where the courier keeps `over` more than due. */
  async function delivered(over = OVER, options: { handIn?: boolean } = {}) {
    const priced = await orders.pricedShop(w.ops);
    const courier = await w.world.courier(w.ops, priced.geo.cityId, {
      online: true,
      location: near,
    });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    await post(courier.auth, `/courier/offers/${offer.id}/accept`, {}).expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(courier.auth, delivery.id, step).expect(200);
    }
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
    const collected = order.payableMinor + over;
    await act(courier.auth, delivery.id, 'delivered', {
      collectedMinor: collected.toString(),
    }).expect(200);
    const t = {
      orderId: placed.orderId,
      courierId: courier.userId,
      marketId: priced.geo.marketId,
      collected,
      over,
    };
    if (options.handIn !== false) await handIn(t.courierId, collected);
    return t;
  }

  /** Finance counts the courier's cash: everything held is handed in. */
  async function handIn(courierId: string, amount: bigint) {
    await post(financeA, `/admin/couriers/${courierId}/cash/close`, {
      countedMinor: amount.toString(),
      expectedHeldMinor: amount.toString(),
    }).expect(200);
  }

  const propose = (
    auth: Auth,
    orderId: string,
    amount: bigint,
    extra: Record<string, unknown> = {},
  ) =>
    post(auth, `/admin/orders/${orderId}/cash-refund-requests`, {
      amountMinor: amount.toString(),
      note: 'Courier kept the change',
      ...extra,
    });
  const approve = (auth: Auth, id: string, version = 0) =>
    post(auth, `/admin/refund-requests/${id}/approve`, { expectedVersion: version });

  /** A proposal by support, approved by finance: the liability. Returns the refund id. */
  async function liability(orderId: string, amount: bigint) {
    const proposed = await propose(support, orderId, amount).expect(201);
    const approved = await approve(financeB, proposed.body.data.id as string).expect(200);
    return approved.body.data.refundId as string;
  }

  /** A finished private evidence upload of `auth` (the bytes are not needed here). */
  async function evidence(
    auth: Auth,
    purpose: 'REFUND_EVIDENCE' | 'COURIER_DOCUMENT' = 'REFUND_EVIDENCE',
  ) {
    const owner = await userId(auth);
    const id = randomUUID();
    await prisma.storedFile.create({
      data: {
        id,
        purpose,
        isPublic: false,
        status: 'READY',
        objectKey: `refund-evidence/${id}.pdf`,
        contentType: 'application/pdf',
        sizeBytes: 100,
        sha256: 'a'.repeat(64),
        ownerId: owner,
        createdById: owner,
        uploadExpiresAt: new Date(Date.now() + 60_000),
        completedAt: new Date(),
      },
    });
    return id;
  }

  const record = async (
    auth: Auth,
    refundId: string,
    channel: 'CASH_HANDOVER' | 'BANK_TRANSFER' = 'CASH_HANDOVER',
  ) =>
    post(auth, `/admin/refunds/${refundId}/disbursement`, {
      channel,
      evidenceFileId: await evidence(auth),
    });
  const confirm = (auth: Auth, id: string, version = 0, idem = key()) =>
    post(auth, `/admin/refund-disbursements/${id}/confirm`, { expectedVersion: version }, idem);
  const rejectDisbursement = (auth: Auth, id: string) =>
    post(auth, `/admin/refund-disbursements/${id}/reject`, {
      expectedVersion: 0,
      reason: 'Customer was not there',
    });

  async function balance(code: string, marketId: string): Promise<bigint> {
    const accounts = await prisma.ledgerAccount.findMany({ where: { code, marketId } });
    let total = 0n;
    for (const a of accounts) {
      const sums = await prisma.ledgerEntry.groupBy({
        by: ['direction'],
        where: { accountId: a.id },
        _sum: { amountMinor: true },
      });
      const side = (d: string) => sums.find((s) => s.direction === d)?._sum.amountMinor ?? 0n;
      total +=
        a.normalSide === 'DEBIT' ? side('DEBIT') - side('CREDIT') : side('CREDIT') - side('DEBIT');
    }
    return total;
  }
  const postingsOf = async (refundId: string) =>
    (await prisma.ledgerTransaction.findMany({ where: { sourceId: refundId } }))
      .map((t) => t.kind)
      .sort();
  const cashPayment = (orderId: string) =>
    prisma.payment.findFirstOrThrow({ where: { orderId, method: 'CASH' } });
  const counters = async (orderId: string) => {
    const p = await cashPayment(orderId);
    return [p.refundReservedMinor, p.refundedMinor];
  };
  const refundRow = (id: string) => prisma.refund.findUniqueOrThrow({ where: { id } });

  /** A proposal written straight into the table, for the database's own barriers. */
  async function rawProposal(orderId: string, data: Record<string, unknown> = {}) {
    const payment = await cashPayment(orderId);
    return prisma.refundRequest.create({
      data: {
        paymentId: payment.id,
        method: 'CASH',
        orderId,
        marketId: payment.marketId,
        currency: payment.currency,
        amountMinor: 1n,
        reasonCode: 'CASH_OVERPAYMENT_KEPT',
        note: 'raw insert',
        proposedBy: payment.id,
        ...data,
      },
    });
  }

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    w = await onlineWorld(app);
    orders = ordering(w.world);
    support = await w.world.staff('SUPPORT');
    financeA = await w.world.staff('FINANCE');
    financeB = await w.world.staff('FINANCE');
    superAdmin = await w.world.superAdmin();
  }, 120_000);

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  it('owes the kept overpayment after four eyes, pays it rounded up after a second person confirms', async () => {
    const t = await delivered();
    expect(await balance('cash_overpayment_suspense', t.marketId)).toBe(OVER);
    const platformCashBefore = await balance('platform_cash', t.marketId);
    const roundingBefore = await balance('cash_rounding_result', t.marketId);

    const proposed = await propose(support, t.orderId, OVER).expect(201);
    expect(proposed.body.data).toMatchObject({
      method: 'CASH',
      attemptId: null,
      reasonCode: 'CASH_OVERPAYMENT_KEPT',
      status: 'PROPOSED',
    });
    const requestId = proposed.body.data.id as string;
    // Nothing is owed or reserved before the second person.
    expect(await counters(t.orderId)).toEqual([0n, 0n]);
    const refundId = (await approve(financeB, requestId).expect(200)).body.data.refundId as string;

    expect(await refundRow(refundId)).toMatchObject({
      method: 'CASH',
      status: 'REQUESTED',
      attemptId: null,
      liability: 'CASH_OVERPAYMENT',
      rootRefundId: refundId,
    });
    expect(await counters(t.orderId)).toEqual([OVER, 0n]);
    expect(await balance('cash_overpayment_suspense', t.marketId)).toBe(0n);
    expect(await balance('refunds_payable', t.marketId)).toBe(OVER);
    expect(await postingsOf(refundId)).toEqual(['refund.liability']);
    // No provider call is ever queued for cash.
    expect(
      await prisma.outboxMessage.count({
        where: { eventType: 'refund.requested', aggregateId: refundId },
      }),
    ).toBe(0);
    const refunds = app.get(RefundsService);
    expect((await refunds.statusByOrder([t.orderId])).get(t.orderId)).toBe('REQUESTED');
    expect(await app.get(RefundExecutionService).execute(refundId)).toBe('SKIPPED');

    const listed = (
      await http().get(`/api/v1/admin/cash-refunds?marketId=${t.marketId}`).set(support).expect(200)
    ).body.data as { refundId: string; cashHandoverMinor: string }[];
    expect(listed).toEqual([
      expect.objectContaining({ refundId, cashHandoverMinor: '10000', disbursement: null }),
    ]);

    const recorded = (await (await record(financeA, refundId)).body).data as {
      id: string;
      paidMinor: string;
    };
    expect(recorded).toMatchObject({
      amountMinor: '9950',
      paidMinor: '10000',
      roundingMinor: '50',
    });
    expect((await refundRow(refundId)).status).toBe('PROCESSING');
    expect(await counters(t.orderId)).toEqual([OVER, 0n]);
    expect(await postingsOf(refundId)).toEqual(['refund.liability']);

    const own = await confirm(financeA, recorded.id);
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);

    await confirm(financeB, recorded.id).expect(200);
    expect((await refundRow(refundId)).status).toBe('SUCCEEDED');
    expect(await counters(t.orderId)).toEqual([OVER, OVER]);
    expect(await postingsOf(refundId)).toEqual(['refund.disbursed', 'refund.liability']);
    expect(await balance('refunds_payable', t.marketId)).toBe(0n);
    expect((await balance('platform_cash', t.marketId)) - platformCashBefore).toBe(-10000n);
    // cash_rounding_result is credit-normal: a loss lowers it.
    expect((await balance('cash_rounding_result', t.marketId)) - roundingBefore).toBe(-50n);
    expect((await refunds.statusByOrder([t.orderId])).get(t.orderId)).toBe('SUCCEEDED');
    expect(
      await prisma.outboxMessage.count({
        where: { eventType: 'refund.succeeded', aggregateId: refundId },
      }),
    ).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { action: { startsWith: 'payments.refund_disbursement_' }, resourceId: recorded.id },
      }),
    ).toBe(2);
  });

  it('a bank transfer is exact, and a rejected payment is retried without a second liability', async () => {
    const t = await delivered();
    const refundId = await liability(t.orderId, OVER);
    const first = (await record(financeA, refundId, 'BANK_TRANSFER')).body.data;
    expect(first).toMatchObject({ paidMinor: '9950', roundingMinor: '0' });
    const own = await rejectDisbursement(financeA, first.id);
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    await rejectDisbursement(financeB, first.id).expect(200);
    expect((await refundRow(refundId)).status).toBe('FAILED');
    expect(await counters(t.orderId)).toEqual([0n, 0n]);
    expect(await balance('refunds_payable', t.marketId)).toBe(OVER);
    const again = await record(financeA, refundId);
    expect([again.status, again.body.error.code]).toEqual([409, 'DISBURSEMENT_EXISTS']);
    const late = await confirm(financeB, first.id, 1);
    expect([late.status, late.body.error.code]).toEqual([409, 'DISBURSEMENT_NOT_OPEN']);

    // A fresh proposal would book the same overpayment twice.
    const fresh = await propose(support, t.orderId, OVER);
    expect([fresh.status, fresh.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
    const retry = await propose(support, t.orderId, OVER, {
      supersedesRefundId: refundId,
    }).expect(201);
    const nextId = (await approve(financeB, retry.body.data.id as string).expect(200)).body.data
      .refundId as string;
    expect(await postingsOf(nextId)).toEqual([]);
    const second = (await record(financeA, nextId, 'BANK_TRANSFER')).body.data;
    await confirm(financeB, second.id).expect(200);
    expect(await postingsOf(nextId)).toEqual(['refund.disbursed']);
    expect(await balance('refunds_payable', t.marketId)).toBe(0n);
    expect(await balance('bank_clearing', t.marketId)).toBe(-9950n);
    expect(await counters(t.orderId)).toEqual([OVER, OVER]);
  });

  it('confirms once, one after the other and in parallel', async () => {
    const t = await delivered();
    const refundId = await liability(t.orderId, OVER);
    const d = (await record(financeA, refundId)).body.data;
    const results = await Promise.all([confirm(financeB, d.id), confirm(superAdmin, d.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const again = await confirm(financeB, d.id, 1);
    expect([again.status, again.body.error.code]).toEqual([409, 'DISBURSEMENT_NOT_OPEN']);
    expect(await postingsOf(refundId)).toEqual(['refund.disbursed', 'refund.liability']);
    expect(await counters(t.orderId)).toEqual([OVER, OVER]);

    // The same request retried replays its first answer.
    const other = await delivered();
    const otherRefund = await liability(other.orderId, OVER);
    const od = (await record(financeA, otherRefund)).body.data;
    const idem = key();
    const one = await confirm(financeB, od.id, 0, idem).expect(200);
    const two = await confirm(financeB, od.id, 0, idem).expect(200);
    expect(two.body.data).toEqual(one.body.data);
    expect(await postingsOf(otherRefund)).toHaveLength(2);
  });

  it('two refunds racing for one overpayment never exceed it', async () => {
    const t = await delivered(10000n);
    const tooMuch = await propose(support, t.orderId, 10001n);
    expect([tooMuch.status, tooMuch.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
    const first = (await propose(support, t.orderId, 6000n).expect(201)).body.data.id as string;
    const second = (await propose(support, t.orderId, 6000n).expect(201)).body.data.id as string;
    const results = await Promise.all([approve(financeA, first), approve(financeB, second)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('REFUND_LIMIT_EXCEEDED');
    expect(await counters(t.orderId)).toEqual([6000n, 0n]);
    expect(await prisma.refund.count({ where: { orderId: t.orderId } })).toBe(1);
  });

  it('refuses the proposer as approver, even SUPER_ADMIN, and a confirmer who recorded', async () => {
    const t = await delivered();
    const proposed = await propose(superAdmin, t.orderId, OVER).expect(201);
    const own = await approve(superAdmin, proposed.body.data.id as string);
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    const refundId = (await approve(financeA, proposed.body.data.id as string).expect(200)).body
      .data.refundId as string;
    const d = (await record(superAdmin, refundId)).body.data;
    const confirmOwn = await confirm(superAdmin, d.id);
    expect([confirmOwn.status, confirmOwn.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    const me = await userId(superAdmin);
    await expect(
      prisma.$executeRaw`
        UPDATE refund_disbursements SET status = 'CONFIRMED', confirmed_by = ${me}::uuid,
               confirmed_at = now() WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/refund_disbursements_four_eyes_check/);
  });

  it('only accepts the recorder’s own finished private evidence', async () => {
    const t = await delivered();
    const refundId = await liability(t.orderId, OVER);
    for (const evidenceFileId of [
      await evidence(financeB),
      await evidence(financeA, 'COURIER_DOCUMENT'),
      randomUUID(),
    ]) {
      const res = await post(financeA, `/admin/refunds/${refundId}/disbursement`, {
        channel: 'CASH_HANDOVER',
        evidenceFileId,
      });
      expect([res.status, res.body.error.code]).toEqual([422, 'EVIDENCE_NOT_ATTACHABLE']);
    }
    expect(await prisma.refundDisbursement.count({ where: { refundId } })).toBe(0);
  });

  it('refuses what is not a handed-in, booked, kept overpayment', async () => {
    const exact = await delivered(0n);
    const none = await propose(support, exact.orderId, 100n);
    expect([none.status, none.body.error.code]).toEqual([409, 'CASH_REFUND_NOT_ALLOWED']);

    const held = await delivered(OVER, { handIn: false });
    const notIn = await propose(support, held.orderId, OVER);
    expect([notIn.status, notIn.body.error.code]).toEqual([409, 'CASH_OVERPAYMENT_NOT_HANDED_IN']);
    await handIn(held.courierId, held.collected);
    await propose(support, held.orderId, OVER).expect(201);
  });

  it('D-031: a failed card refund is never repaid in cash', async () => {
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
    });
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await app.get(OnlinePaymentsService).syncAttempt(attempt.id, 'SYSTEM');
    await prisma.$transaction((tx) =>
      app.get(OrderLifecycle).apply(tx, {
        orderId,
        to: 'REJECTED',
        actor: { type: 'MERCHANT', id: null },
        reasonCode: 'STORE_BUSY',
      }),
    );
    const failed = await prisma.refund.findFirstOrThrow({ where: { orderId } });
    w.fake.setRefundScenario(failed.id, 'fail');
    await app.get(RefundExecutionService).execute(failed.id);
    expect((await refundRow(failed.id)).status).toBe('FAILED');

    const card = await prisma.payment.findFirstOrThrow({ where: { orderId, method: 'ONLINE' } });
    await expect(
      prisma.refundRequest.create({
        data: {
          paymentId: card.id,
          method: 'CASH',
          orderId,
          marketId: card.marketId,
          currency: card.currency,
          amountMinor: 1n,
          reasonCode: 'CASH_OVERPAYMENT_KEPT',
          note: 'raw insert',
          proposedBy: card.id,
        },
      }),
    ).rejects.toThrow(/belongs to the order's cash payment/);

    const code = 'CASH_REFUND_FOR_FAILED_PROVIDER_REFUND_NOT_APPROVED';
    const onOrder = await propose(support, orderId, failed.amountMinor, {
      supersedesRefundId: failed.id,
    });
    expect([onOrder.status, onOrder.body.error.code]).toEqual([409, code]);
    const t = await delivered();
    const viaCash = await propose(support, t.orderId, OVER, { supersedesRefundId: failed.id });
    expect([viaCash.status, viaCash.body.error.code]).toEqual([409, code]);
    expect(await prisma.refund.count({ where: { orderId, method: 'CASH' } })).toBe(0);

    // The trigger refuses it too: a CASH row superseding the failed card refund.
    const payment = await cashPayment(t.orderId);
    const proposal = await prisma.refundRequest.create({
      data: {
        paymentId: payment.id,
        method: 'CASH',
        orderId: t.orderId,
        marketId: t.marketId,
        currency: payment.currency,
        amountMinor: OVER,
        reasonCode: 'CASH_OVERPAYMENT_KEPT',
        note: 'raw insert',
        supersedesRefundId: failed.id,
        proposedBy: payment.id,
      },
    });
    await expect(
      prisma.$executeRaw`
        INSERT INTO refunds (id, payment_id, order_id, market_id, currency, method, amount_minor,
               origin, reason_code, refund_request_id, idempotency_key, supersedes_refund_id,
               root_refund_id, liability, updated_at)
        SELECT x.id, ${payment.id}::uuid, ${t.orderId}::uuid, ${t.marketId}::uuid,
               ${payment.currency}, 'CASH', ${OVER}::bigint, 'MANUAL', 'CASH_OVERPAYMENT_KEPT',
               ${proposal.id}::uuid, 'refund:' || x.id::text, ${failed.id}::uuid,
               ${failed.rootRefundId}::uuid, 'CASH_OVERPAYMENT', now()
          FROM (SELECT uuidv7() AS id) x`,
    ).rejects.toThrow(/superseding cash refund/);
  });

  it('the database enforces the limits, the states and four eyes without the service', async () => {
    const t = await delivered();
    const payment = await cashPayment(t.orderId);
    await expect(
      prisma.$executeRaw`
        UPDATE payments SET refund_reserved_minor = collected_minor + 1
         WHERE id = ${payment.id}::uuid`,
    ).rejects.toThrow(/payments_refund_counters_check/);

    const refundId = await liability(t.orderId, OVER);
    const first = await refundRow(refundId);
    // A second root refund of the same overpayment, straight into the table.
    const insert = async () => {
      const proposal = await prisma.refundRequest.create({
        data: {
          paymentId: payment.id,
          method: 'CASH',
          orderId: t.orderId,
          marketId: t.marketId,
          currency: payment.currency,
          amountMinor: 1n,
          reasonCode: 'CASH_OVERPAYMENT_KEPT',
          note: 'raw insert',
          proposedBy: first.paymentId,
        },
      });
      const id = randomUUID();
      return prisma.$executeRaw`
        INSERT INTO refunds (id, payment_id, order_id, market_id, currency, method, amount_minor,
               origin, reason_code, refund_request_id, idempotency_key, root_refund_id, liability,
               updated_at)
        VALUES (${id}::uuid, ${payment.id}::uuid, ${t.orderId}::uuid, ${t.marketId}::uuid,
               ${payment.currency}, 'CASH', 1, 'MANUAL', 'CASH_OVERPAYMENT_KEPT',
               ${proposal.id}::uuid, ${`refund:${id}`}, ${id}::uuid, 'CASH_OVERPAYMENT', now())`;
    };
    await expect(insert()).rejects.toThrow(/exceed the overpayment/);

    const succeed = () => prisma.$executeRaw`
      UPDATE refunds SET status = 'SUCCEEDED', settled_at = now() WHERE id = ${refundId}::uuid`;
    await expect(succeed()).rejects.toThrow(/needs its disbursement/);
    const recorder = await userId(financeA);
    const raw = async (data: Record<string, unknown>) =>
      prisma.refundDisbursement.create({
        data: {
          refundId,
          marketId: t.marketId,
          currency: payment.currency,
          channel: 'CASH_HANDOVER',
          amountMinor: OVER,
          paidMinor: 10000n,
          roundingMinor: 50n,
          incrementMinor: 100n,
          evidenceFileId: await evidence(financeA),
          recordedBy: recorder,
          ...data,
        },
      });
    for (const evidenceFileId of [
      await evidence(financeB),
      await evidence(financeA, 'COURIER_DOCUMENT'),
    ]) {
      await expect(raw({ evidenceFileId })).rejects.toThrow(/own finished private upload/);
    }
    // Another increment than the market's, a paid amount off the increment, a rounded transfer.
    await expect(raw({ incrementMinor: 500n, paidMinor: 10000n })).rejects.toThrow(
      /market's cash increment/,
    );
    await expect(raw({ paidMinor: 9999n, roundingMinor: 49n })).rejects.toThrow(
      /refund_disbursements_rounding_check/,
    );
    await expect(raw({ channel: 'BANK_TRANSFER' })).rejects.toThrow(
      /refund_disbursements_rounding_check/,
    );
    await record(financeA, refundId);
    // Recorded is not confirmed.
    await expect(succeed()).rejects.toThrow(/needs its disbursement/);
    await expect(
      prisma.$executeRaw`
        UPDATE refund_disbursements SET paid_minor = paid_minor + 100
         WHERE refund_id = ${refundId}::uuid`,
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`DELETE FROM refund_disbursements WHERE refund_id = ${refundId}::uuid`,
    ).rejects.toThrow(/permission denied for table refund_disbursements/);
    expect((await refundRow(refundId)).status).toBe('PROCESSING');
  });

  it('the database ties a proposal’s method to its attempt, reason and allocation', async () => {
    const t = await delivered();
    for (const data of [
      { method: 'PROVIDER', reasonCode: 'OTHER' },
      { attemptId: randomUUID() },
      { allocation: { platformMinor: '1' } },
      { reasonCode: 'OTHER' },
      { method: 'PROVIDER', attemptId: randomUUID() },
    ]) {
      await expect(rawProposal(t.orderId, data)).rejects.toThrow(/refund_requests_method_check/);
    }
    for (const column of ['collected_minor', 'expected_minor']) {
      await expect(
        prisma.$executeRawUnsafe(
          `UPDATE payments SET ${column} = ${column} + 1 WHERE order_id = $1::uuid AND method = 'CASH'`,
          t.orderId,
        ),
      ).rejects.toThrow(/collected cash amounts are final/);
    }
  });

  it('the database keeps a cash refund to recorded, then confirmed or rejected', async () => {
    const t = await delivered();
    const refundId = await liability(t.orderId, OVER);
    const move = (status: string) =>
      prisma.$executeRawUnsafe(
        `UPDATE refunds SET status = '${status}', settled_at = now() WHERE id = $1::uuid`,
        refundId,
      );
    for (const status of ['FAILED', 'UNKNOWN', 'SUCCEEDED']) {
      await expect(move(status)).rejects.toThrow(/needs its disbursement/);
    }
    const d = (await record(financeA, refundId)).body.data;
    // Recorded, not rejected: the refund cannot fail, and cash is never UNKNOWN.
    for (const status of ['FAILED', 'UNKNOWN']) {
      await expect(move(status)).rejects.toThrow(/needs its disbursement/);
    }
    const rejectRaw = (by: string, reason: string) => prisma.$executeRaw`
      UPDATE refund_disbursements
         SET status = 'REJECTED', rejected_by = ${by}::uuid, rejected_at = now(),
             rejection_reason = ${reason}
       WHERE id = ${d.id}::uuid`;
    await expect(rejectRaw(await userId(financeA), 'Not there')).rejects.toThrow(
      /refund_disbursements_four_eyes_check/,
    );
    await expect(rejectRaw(await userId(financeB), ' no ')).rejects.toThrow(
      /refund_disbursements_decision_check/,
    );
  });

  it("another order's failed cash refund cannot be retried against this order", async () => {
    const theirs = await delivered();
    const failedId = await liability(theirs.orderId, OVER);
    const d = (await record(financeA, failedId)).body.data;
    await rejectDisbursement(financeB, d.id).expect(200);
    const mine = await delivered();
    const res = await propose(support, mine.orderId, OVER, { supersedesRefundId: failedId });
    expect([res.status, res.body.error.code]).toEqual([409, 'REFUND_NOT_SUPERSEDABLE']);
    expect(await prisma.refundRequest.count({ where: { orderId: mine.orderId } })).toBe(0);
  });

  it('a failed cash refund has one successor, also when two retries race', async () => {
    const t = await delivered();
    const failedId = await liability(t.orderId, OVER);
    const d = (await record(financeA, failedId)).body.data;
    await rejectDisbursement(financeB, d.id).expect(200);
    const failed = await refundRow(failedId);

    // Two people propose the retry at once: one open retry, then one successor.
    const proposals = await Promise.all(
      [support, financeA].map((auth) =>
        propose(auth, t.orderId, OVER, { supersedesRefundId: failedId }),
      ),
    );
    expect(proposals.map((r) => r.status).sort()).toEqual([201, 409]);
    const retryId = proposals.find((r) => r.status === 201)!.body.data.id as string;
    const results = await Promise.all([approve(financeB, retryId), approve(superAdmin, retryId)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const successors = () => prisma.refund.count({ where: { supersedesRefundId: failedId } });
    expect(await successors()).toBe(1);

    // Straight into the table: the unique index refuses a second successor.
    const proposal = await rawProposal(t.orderId, {
      amountMinor: OVER,
      supersedesRefundId: failedId,
    });
    await expect(
      prisma.$executeRaw`
        INSERT INTO refunds (id, payment_id, order_id, market_id, currency, method, amount_minor,
               origin, reason_code, refund_request_id, idempotency_key, supersedes_refund_id,
               root_refund_id, liability, updated_at)
        SELECT x.id, ${failed.paymentId}::uuid, ${t.orderId}::uuid, ${t.marketId}::uuid,
               ${failed.currency}, 'CASH', ${OVER}::bigint, 'MANUAL', 'CASH_OVERPAYMENT_KEPT',
               ${proposal.id}::uuid, 'refund:' || x.id::text, ${failedId}::uuid,
               ${failed.rootRefundId}::uuid, 'CASH_OVERPAYMENT', now()
          FROM (SELECT uuidv7() AS id) x`,
    ).rejects.toThrow(/supersedes_refund_id/);
    expect(await successors()).toBe(1);
  });

  it('two people recording, or confirming against rejecting, leave one outcome', async () => {
    const t = await delivered();
    const refundId = await liability(t.orderId, OVER);
    const recorded = await Promise.all([record(financeA, refundId), record(financeB, refundId)]);
    const winners = recorded.filter((r) => r.status < 300);
    expect(winners).toHaveLength(1);
    expect(recorded.find((r) => r.status >= 300)!.body.error.code).toBe('DISBURSEMENT_EXISTS');
    const d = winners[0]!.body.data;

    const [confirmed, rejected] = await Promise.all([
      confirm(superAdmin, d.id),
      rejectDisbursement(superAdmin, d.id),
    ]);
    expect([confirmed.status, rejected.status].sort()).toEqual([200, 409]);
    const paid = confirmed.status === 200;
    expect((await refundRow(refundId)).status).toBe(paid ? 'SUCCEEDED' : 'FAILED');
    expect(await counters(t.orderId)).toEqual(paid ? [OVER, OVER] : [0n, 0n]);
    expect(await postingsOf(refundId)).toEqual(
      paid ? ['refund.disbursed', 'refund.liability'] : ['refund.liability'],
    );
  });

  it('one receipt never backs two payments', async () => {
    const t = await delivered(10000n);
    const first = await liability(t.orderId, 4000n);
    const second = await liability(t.orderId, 6000n);
    const evidenceFileId = await evidence(financeA);
    const body = { channel: 'BANK_TRANSFER', evidenceFileId };
    await post(financeA, `/admin/refunds/${first}/disbursement`, body).expect(201);
    const again = await post(financeA, `/admin/refunds/${second}/disbursement`, body);
    expect([again.status, again.body.error.code]).toEqual([422, 'EVIDENCE_NOT_ATTACHABLE']);
    await expect(
      prisma.refundDisbursement.create({
        data: {
          refundId: second,
          marketId: t.marketId,
          currency: (await cashPayment(t.orderId)).currency,
          channel: 'BANK_TRANSFER',
          amountMinor: 6000n,
          paidMinor: 6000n,
          roundingMinor: 0n,
          incrementMinor: 1n,
          evidenceFileId,
          recordedBy: await userId(financeA),
        },
      }),
    ).rejects.toThrow(/evidence_file_id|Unique constraint/);
  });

  it('shows the evidence only through the audited payments route', async () => {
    const t = await delivered();
    const refundId = await liability(t.orderId, OVER);
    const d = (await record(financeA, refundId)).body.data;
    const { evidenceFileId } = await prisma.refundDisbursement.findUniqueOrThrow({
      where: { id: d.id },
    });
    const url = `/api/v1/admin/refund-disbursements/${d.id}/evidence`;
    await http().get(url).set(support).expect(403);
    const link = await http().get(url).set(financeB).expect(200);
    expect(link.body.data.url).toEqual(expect.any(String));
    expect(
      await prisma.auditLog.count({
        where: {
          action: 'file.viewed',
          resourceId: evidenceFileId,
          actorId: await userId(financeB),
        },
      }),
    ).toBe(1);
    for (const auth of [financeA, financeB, superAdmin]) {
      await http().get(`/api/v1/files/${evidenceFileId}`).set(auth).expect(404);
    }
  });

  it('keeps markets apart', async () => {
    const a = await delivered(10000n);
    const b = await delivered(20000n);
    const refundId = await liability(a.orderId, 10000n);
    const d = (await record(financeA, refundId)).body.data;
    await confirm(financeB, d.id).expect(200);

    expect(await balance('cash_overpayment_suspense', b.marketId)).toBe(20000n);
    expect(await balance('refunds_payable', b.marketId)).toBe(0n);
    const listed = (
      await http().get(`/api/v1/admin/cash-refunds?marketId=${b.marketId}`).set(financeA)
    ).body.data;
    expect(listed).toEqual([]);
    const lines = await prisma.ledgerTransaction.findMany({ where: { sourceId: refundId } });
    expect(new Set(lines.map((l) => l.marketId))).toEqual(new Set([a.marketId]));
    // A row claiming another market is refused by the database.
    const other = await liability(b.orderId, 20000n);
    await expect(
      prisma.refundDisbursement.create({
        data: {
          refundId: other,
          marketId: a.marketId,
          currency: 'YER',
          channel: 'BANK_TRANSFER',
          amountMinor: 20000n,
          paidMinor: 20000n,
          roundingMinor: 0n,
          incrementMinor: 1n,
          evidenceFileId: await evidence(financeA),
          recordedBy: await userId(financeA),
        },
      }),
    ).rejects.toThrow(/must equal the refund/);

    // Paged newest first: `data` stays the array, the cursor is in `meta`.
    const get = (query: string) => http().get(`/api/v1/admin/cash-refunds?${query}`).set(financeA);
    const first = (await get('limit=1').expect(200)).body;
    expect(first.data.map((r: { refundId: string }) => r.refundId)).toEqual([other]);
    const second = (await get(`limit=1&cursor=${first.meta.nextCursor}`).expect(200)).body;
    expect(second.data.map((r: { refundId: string }) => r.refundId)).toEqual([refundId]);
    const ofOrder = (await get(`orderId=${a.orderId}`).expect(200)).body;
    expect(ofOrder.data.map((r: { refundId: string }) => r.refundId)).toEqual([refundId]);
    expect(ofOrder.meta.nextCursor).toBeNull();
    const unknown = await get(`cursor=${randomUUID()}`);
    expect([unknown.status, unknown.body.error.code]).toEqual([400, 'INVALID_CURSOR']);
  });

  const refundsOfOrder = async (orderId: string) =>
    (await http().get(`/api/v1/admin/orders/${orderId}/refunds`).set(support).expect(200)).body
      .data as { refundableMinor: string | null; refunds: Record<string, unknown>[] };

  it('shows what a cash proposal would accept, from the proposal’s own checks', async () => {
    const t = await delivered(10000n, { handIn: false });
    expect((await refundsOfOrder(t.orderId)).refundableMinor).toBeNull();
    await handIn(t.courierId, t.collected);
    const { orderNumber } = await prisma.order.findUniqueOrThrow({ where: { id: t.orderId } });
    expect(await refundsOfOrder(t.orderId)).toEqual({
      orderId: t.orderId,
      orderNumber: String(orderNumber),
      currency: 'YER',
      refundableMinor: '10000',
      refundableMethod: 'CASH',
      refunds: [],
    });
    const over = await propose(support, t.orderId, 10001n);
    expect([over.status, over.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
    // The maximum is accepted, and a waiting proposal reserves nothing.
    await propose(support, t.orderId, 10000n).expect(201);
    expect((await refundsOfOrder(t.orderId)).refundableMinor).toBe('10000');

    const first = await liability(t.orderId, 4000n);
    const partly = await refundsOfOrder(t.orderId);
    expect(partly.refundableMinor).toBe('6000');
    expect(partly.refunds).toEqual([
      expect.objectContaining({
        id: first,
        method: 'CASH',
        status: 'REQUESTED',
        amountMinor: '4000',
        origin: 'MANUAL',
        reasonCode: 'CASH_OVERPAYMENT_KEPT',
        settledAt: null,
        supersedesRefundId: null,
      }),
    ]);
    const more = await propose(support, t.orderId, 6001n);
    expect([more.status, more.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
    const rest = await liability(t.orderId, 6000n);
    expect((await refundsOfOrder(t.orderId)).refundableMinor).toBeNull();

    // A rejected payment leaves the liability: only its retry, not a new proposal.
    const d = (await record(financeA, rest)).body.data;
    await rejectDisbursement(financeB, d.id).expect(200);
    const failed = await refundsOfOrder(t.orderId);
    expect(failed.refundableMinor).toBeNull();
    expect(failed.refunds.map((r) => r['status'])).toEqual(['REQUESTED', 'FAILED']);

    const exact = await delivered(0n);
    expect((await refundsOfOrder(exact.orderId)).refundableMinor).toBeNull();
  });

  it('every mutation needs a recent sign-in', async () => {
    const t = await delivered();
    const proposed = await propose(support, t.orderId, OVER).expect(201);
    const stale = await w.world.staff('FINANCE');
    await prisma.userSession.updateMany({
      where: { userId: await userId(stale) },
      data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
    });
    const id = randomUUID();
    for (const res of [
      await propose(stale, t.orderId, OVER),
      await approve(stale, proposed.body.data.id as string),
      await post(stale, `/admin/refunds/${id}/disbursement`, {
        channel: 'CASH_HANDOVER',
        evidenceFileId: id,
      }),
      await confirm(stale, id),
      await rejectDisbursement(stale, id),
    ]) {
      expect([res.status, res.body.error.code]).toEqual([403, 'RECENT_AUTH_REQUIRED']);
    }
    // Uploading evidence is for those who may disburse.
    const denied = await post(support, '/files/uploads', {
      purpose: 'REFUND_EVIDENCE',
      contentType: 'application/pdf',
      sizeBytes: 100,
    });
    expect([denied.status, denied.body.error.code]).toEqual([403, 'FORBIDDEN']);
  });
});
