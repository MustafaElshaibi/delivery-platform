import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccrualBackfillService } from '../../src/modules/delivery/application/accrual-backfill.service.js';
import { AccrualPostingService } from '../../src/modules/delivery/application/accrual-posting.service.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-SETTLEMENT-002 R3 (D-040): courier pay additions (N7) and compensation (N8) post to the
 * ledger in the transaction of their approval; a rejection posts nothing; the back-post command is
 * idempotent, market-scoped and refused in production. Ledger rows are immutable, so every test
 * uses its own deliveries (each in its own market).
 */
describe('Accrual postings (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let accruals: AccrualPostingService;
  let backfill: AccrualBackfillService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let finance: Auth;
  let finance2: Auth;
  let support: Auth;
  const http = () => world.http();
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send(body);

  /** `rates` runs before dispatch: an offer fixes the addition rates then (T-DELIVERY-012). */
  async function assigned(rates?: (marketId: string) => Promise<unknown>) {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await rates?.(priced.geo.marketId);
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({})
      .expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    return { ...priced, ...placed, courier, delivery };
  }

  /** A failed, resolved incident (the customer is responsible) that either party may be paid for. */
  async function resolvedIncident() {
    const t = await assigned();
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(t.courier.auth, t.delivery.id, step).expect(200);
    }
    await act(t.courier.auth, t.delivery.id, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.delivery.id },
    });
    await http()
      .post(`/api/v1/merchant/orders/${t.orderId}/confirm-return`)
      .set(t.shop.owner)
      .expect(200);
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({
        resolution: 'RETURNED_TO_STORE',
        responsibleParty: 'CUSTOMER',
        note: 'Wrong address',
      })
      .expect(200);
    return { ...t, incidentId: incident.id };
  }

  const proposeAddition = (
    t: { delivery: { id: string }; geo: { marketId: string } },
    amount = '7000',
  ) =>
    http()
      .post(`/api/v1/admin/deliveries/${t.delivery.id}/courier-pay-additions`)
      .set(finance)
      .send({
        marketId: t.geo.marketId,
        kind: 'BONUS',
        amountMinor: amount,
        reason: 'Delivered in heavy rain',
      })
      .expect(201);
  const decideAddition = (id: string, step: 'approve' | 'reject') =>
    http().post(`/api/v1/admin/courier-pay-additions/${id}/${step}`).set(finance2).send({});
  const proposeCompensation = (incidentId: string, beneficiary: 'COURIER' | 'MERCHANT') =>
    http()
      .post(`/api/v1/admin/delivery-incidents/${incidentId}/compensation-proposals`)
      .set(finance)
      .send({ beneficiary, amountMinor: '25000', reason: 'Trip made to a wrong address' })
      .expect(201);
  const decideCompensation = (id: string, step: 'approve' | 'reject') =>
    http().post(`/api/v1/admin/compensation-proposals/${id}/${step}`).set(finance2).send({});

  /** The postings of one business row, with the account code and owner of every line. */
  async function postingsOf(sourceType: string, sourceId: string) {
    const rows = await prisma.ledgerTransaction.findMany({
      where: { sourceType, sourceId },
      include: { entries: { include: { account: true } } },
    });
    return rows.map((r) => ({
      kind: r.kind,
      ruleKey: r.ruleKey,
      marketId: r.marketId,
      metadata: r.metadata as Record<string, unknown>,
      lines: r.entries
        .map((e) => [e.account.code, e.account.ownerId, e.direction, e.amountMinor] as const)
        .sort((a, b) => a[0].localeCompare(b[0])),
    }));
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    accruals = app.get(AccrualPostingService);
    backfill = app.get(AccrualBackfillService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    finance2 = await world.staff('FINANCE');
    support = await world.staff('SUPPORT');
  });

  /** Replaces a posting method for its next call only (ESM Jest has no module mocks to use). */
  type Method = 'postAddition' | 'postCompensation';
  const replaceOnce = (name: Method, replacement: () => Promise<null>) => {
    const original = accruals[name].bind(accruals);
    (accruals as unknown as Record<string, unknown>)[name] = () => {
      (accruals as unknown as Record<string, unknown>)[name] = original;
      return replacement();
    };
  };
  const failOnce = (name: Method) =>
    replaceOnce(name, () => Promise.reject(new Error('ledger unavailable')));
  const skipOnce = (name: Method) => replaceOnce(name, () => Promise.resolve(null));

  afterAll(async () => {
    await app.close();
  });

  it('a manual addition posts N7 once at approval (concurrent double approval), a rejection posts nothing', async () => {
    const t = await assigned();
    const first = (await proposeAddition(t)).body.data;
    expect(await postingsOf('courier_pay_addition', first.id)).toEqual([]);

    const race = await Promise.all([
      decideAddition(first.id, 'approve'),
      decideAddition(first.id, 'approve'),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const posted = await postingsOf('courier_pay_addition', first.id);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      kind: 'courier.addition_accrued',
      ruleKey: 'courier.addition_accrued.manual',
      marketId: t.geo.marketId,
    });
    expect(posted[0]!.metadata.backfill).toBeUndefined();
    expect(posted[0]!.lines).toEqual([
      ['courier_payable', t.courier.userId, 'CREDIT', 7000n],
      ['expense_courier_cost', null, 'DEBIT', 7000n],
    ]);

    const rejected = (await proposeAddition(t, '100')).body.data;
    await decideAddition(rejected.id, 'reject').expect(200);
    expect(await postingsOf('courier_pay_addition', rejected.id)).toEqual([]);
  });

  it('approval and posting are atomic: a failing posting rolls the approval back', async () => {
    const t = await assigned();
    const row = (await proposeAddition(t)).body.data;
    failOnce('postAddition');
    const failed = await decideAddition(row.id, 'approve');
    expect(failed.status).toBe(500);
    const after = await prisma.courierPayAddition.findUniqueOrThrow({ where: { id: row.id } });
    expect(after).toMatchObject({ status: 'PROPOSED', decidedBy: null, decidedAt: null });
    expect(await postingsOf('courier_pay_addition', row.id)).toEqual([]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.pay_addition_approved', resourceId: row.id },
      }),
    ).toBe(0);
    // The same approval works once the ledger is back.
    await decideAddition(row.id, 'approve').expect(200);
    expect(await postingsOf('courier_pay_addition', row.id)).toHaveLength(1);
  });

  it('a failing compensation posting rolls the approval back; approval posts N8 to the merchant or courier', async () => {
    const m = await resolvedIncident();
    const proposal = (await proposeCompensation(m.incidentId, 'MERCHANT')).body.data;
    failOnce('postCompensation');
    expect((await decideCompensation(proposal.id, 'approve')).status).toBe(500);
    expect(
      await prisma.compensationProposal.findUniqueOrThrow({ where: { id: proposal.id } }),
    ).toMatchObject({ status: 'PROPOSED', decidedBy: null });
    expect(await postingsOf('compensation_proposal', proposal.id)).toEqual([]);

    const race = await Promise.all([
      decideCompensation(proposal.id, 'approve'),
      decideCompensation(proposal.id, 'approve'),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const merchantId =
      proposal.beneficiaryId ??
      (await prisma.compensationProposal.findUniqueOrThrow({ where: { id: proposal.id } }))
        .beneficiaryId;
    const posted = await postingsOf('compensation_proposal', proposal.id);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      kind: 'compensation.accrued',
      ruleKey: 'compensation.accrued.merchant',
      marketId: m.geo.marketId,
    });
    expect(posted[0]!.lines).toEqual([
      ['expense_merchant_compensation', null, 'DEBIT', 25000n],
      ['merchant_payable', merchantId, 'CREDIT', 25000n],
    ]);

    const c = await resolvedIncident();
    const courierProposal = (await proposeCompensation(c.incidentId, 'COURIER')).body.data;
    await decideCompensation(courierProposal.id, 'approve').expect(200);
    expect((await postingsOf('compensation_proposal', courierProposal.id))[0]).toMatchObject({
      ruleKey: 'compensation.accrued.courier',
      lines: [
        ['courier_payable', c.courier.userId, 'CREDIT', 25000n],
        ['expense_courier_compensation', null, 'DEBIT', 25000n],
      ],
    });

    const rejected = (await proposeCompensation((await resolvedIncident()).incidentId, 'MERCHANT'))
      .body.data;
    await decideCompensation(rejected.id, 'reject').expect(200);
    expect(await postingsOf('compensation_proposal', rejected.id)).toEqual([]);
  });

  it('a calculated addition posts at creation: waiting is cost, failed-delivery pay is compensation', async () => {
    const t = await assigned((marketId) =>
      http()
        .post('/api/v1/admin/courier-addition-rules')
        .set(finance)
        .send({
          scope: 'MARKET',
          scopeId: marketId,
          fixture: true,
          kind: 'FAILED_DELIVERY',
          fixedMinor: '3000',
        })
        .expect(201),
    );
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(t.courier.auth, t.delivery.id, step).expect(200);
    }
    await act(t.courier.auth, t.delivery.id, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.delivery.id },
    });
    await http()
      .post(`/api/v1/merchant/orders/${t.orderId}/confirm-return`)
      .set(t.shop.owner)
      .expect(200);
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({
        resolution: 'RETURNED_TO_STORE',
        responsibleParty: 'CUSTOMER',
        note: 'Wrong address',
      })
      .expect(200);
    const row = await prisma.courierPayAddition.findFirstOrThrow({
      where: { deliveryId: t.delivery.id, kind: 'FAILED_DELIVERY' },
    });
    const posted = await postingsOf('courier_pay_addition', row.id);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      ruleKey: 'courier.addition_accrued.compensation',
      marketId: t.geo.marketId,
      lines: [
        ['courier_payable', t.courier.userId, 'CREDIT', 3000n],
        ['expense_courier_compensation', null, 'DEBIT', 3000n],
      ],
    });
  });

  describe('postings:backfill-accruals', () => {
    /** Approved rows with no posting, as approved before R3. */
    async function unpostedApproved() {
      const t = await assigned();
      const addition = (await proposeAddition(t)).body.data;
      skipOnce('postAddition');
      await decideAddition(addition.id, 'approve').expect(200);
      const inc = await resolvedIncident();
      const proposal = (await proposeCompensation(inc.incidentId, 'MERCHANT')).body.data;
      skipOnce('postCompensation');
      await decideCompensation(proposal.id, 'approve').expect(200);
      expect(await postingsOf('courier_pay_addition', addition.id)).toEqual([]);
      expect(await postingsOf('compensation_proposal', proposal.id)).toEqual([]);
      return { t, addition: addition.id as string, inc, proposal: proposal.id as string };
    }
    const options = (market: string) => ({ dryRun: false, market, environment: 'test' });

    it('dry-run lists counts and posts nothing; the run is idempotent and market-scoped', async () => {
      const a = await unpostedApproved();
      const b = await unpostedApproved();
      const marketA = a.t.geo.marketId;
      const marketB = b.t.geo.marketId;

      const dry = await backfill.run({ ...options(marketA), dryRun: true });
      expect(dry).toHaveLength(1);
      expect(dry[0]).toMatchObject({
        marketId: marketA,
        additions: { toPost: 1, posted: 0 },
        compensations: { approved: 0, toPost: 0 },
      });
      expect(await postingsOf('courier_pay_addition', a.addition)).toEqual([]);

      const decidedAt = (
        await prisma.courierPayAddition.findUniqueOrThrow({ where: { id: a.addition } })
      ).decidedAt!;
      const first = await backfill.run(options(marketA));
      expect(first[0]).toMatchObject({ additions: { posted: 1 }, compensations: { posted: 0 } });
      const posted = await postingsOf('courier_pay_addition', a.addition);
      expect(posted).toHaveLength(1);
      expect(posted[0]!.metadata).toMatchObject({
        backfill: true,
        originalApprovedAt: decidedAt.toISOString(),
      });
      expect(posted[0]!.lines).toEqual([
        ['courier_payable', a.t.courier.userId, 'CREDIT', 7000n],
        ['expense_courier_cost', null, 'DEBIT', 7000n],
      ]);

      // Cross-market isolation: market B is untouched, and only its own rows post when it runs.
      expect(await postingsOf('courier_pay_addition', b.addition)).toEqual([]);
      const count = () => prisma.ledgerTransaction.count({ where: { marketId: marketA } });
      const before = await count();
      const again = await backfill.run(options(marketA));
      expect(again[0]).toMatchObject({ additions: { toPost: 0, posted: 0 } });
      expect(await count()).toBe(before);

      const second = await backfill.run(options(marketB));
      expect(second[0]).toMatchObject({ additions: { posted: 1 }, compensations: { posted: 0 } });
      expect((await postingsOf('courier_pay_addition', b.addition))[0]!.marketId).toBe(marketB);

      const compMarket = a.inc.geo.marketId;
      const comp = await backfill.run(options(compMarket));
      expect(comp[0]).toMatchObject({ compensations: { posted: 1 } });
      const compPosted = await postingsOf('compensation_proposal', a.proposal);
      expect(compPosted).toHaveLength(1);
      expect(compPosted[0]!.marketId).toBe(compMarket);
      expect(compPosted[0]!.metadata).toMatchObject({ backfill: true });
      const rerun = await backfill.run(options(compMarket));
      expect(rerun[0]).toMatchObject({ compensations: { toPost: 0, posted: 0 } });
      expect(await postingsOf('compensation_proposal', a.proposal)).toHaveLength(1);
    });

    it('a row posted live is not posted again, and a rejected row never is', async () => {
      const t = await assigned();
      const live = (await proposeAddition(t)).body.data;
      await decideAddition(live.id, 'approve').expect(200);
      const rejected = (await proposeAddition(t, '100')).body.data;
      await decideAddition(rejected.id, 'reject').expect(200);
      const report = await backfill.run(options(t.geo.marketId));
      expect(report[0]).toMatchObject({
        additions: { approved: 1, alreadyPosted: 1, toPost: 0, posted: 0 },
      });
      expect(await postingsOf('courier_pay_addition', live.id)).toHaveLength(1);
      expect(await postingsOf('courier_pay_addition', rejected.id)).toEqual([]);
    });

    it('is refused in production unless explicitly overridden; a dry run is allowed', async () => {
      await expect(
        backfill.run({ dryRun: false, environment: 'production' }),
      ).rejects.toMatchObject({ code: 'BACKFILL_REFUSED_IN_PRODUCTION' });
      const t = await assigned();
      await expect(
        backfill.run({ dryRun: true, environment: 'production', market: t.geo.marketId }),
      ).resolves.toHaveLength(1);
      await expect(
        backfill.run({ dryRun: false, environment: 'production', market: 'no-such-market' }),
      ).rejects.toMatchObject({ code: 'BACKFILL_REFUSED_IN_PRODUCTION' });
      await expect(
        backfill.run({
          dryRun: false,
          environment: 'production',
          allowProduction: true,
          market: 'no-such-market',
        }),
      ).rejects.toMatchObject({ code: 'MARKET_NOT_FOUND' });
    });
  });
});
