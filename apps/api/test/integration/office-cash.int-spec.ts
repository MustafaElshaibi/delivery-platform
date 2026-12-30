import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { unzip } from '../helpers/unzip.js';

/**
 * T-SETTLEMENT-008 (D-074e, D-074h, D-173a to D-173h): office and courier cash records against
 * real PostgreSQL and Redis. Development posting rules (no accountant review). Each group of tests
 * uses its own market, so its balances are its own.
 */

const ALL_FLOWS = {
  bankDeposits: true,
  officeCounts: true,
  debtRepayments: true,
  shortagePayments: true,
  extraCash: true,
  companyTransfers: true,
  bankCharges: true,
  bankName: 'Test Bank',
};

type Person = { auth: Auth; id: string };

describe('Office and courier cash (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let a: Person;
  let b: Person;
  let c: Person;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  async function person(role: 'FINANCE' | 'SUPPORT' = 'FINANCE'): Promise<Person> {
    const auth = await world.staff(role);
    const me = await http().get('/api/v1/me').set(auth).expect(200);
    return { auth, id: me.body.data.id as string };
  }

  async function market(policy: object | null = ALL_FLOWS) {
    const geo = await world.geography(ops);
    if (policy) {
      await orders.setPolicy(a.auth, 'accounting.office_cash', 'MARKET', geo.marketId, policy);
    }
    return geo;
  }

  async function evidence(by: Person): Promise<string> {
    const file = await prisma.storedFile.create({
      data: {
        purpose: 'OFFICE_CASH_EVIDENCE',
        isPublic: false,
        status: 'READY',
        objectKey: `office-cash-evidence/${randomUUID()}.pdf`,
        contentType: 'application/pdf',
        sizeBytes: 10,
        ownerId: by.id,
        createdById: by.id,
        uploadExpiresAt: new Date(),
        completedAt: new Date(),
        sha256: 'a'.repeat(64),
      },
    });
    return file.id;
  }

  const propose = (by: Person, body: Record<string, unknown>) =>
    http()
      .post('/api/v1/admin/office-cash/records')
      .set(by.auth)
      .set('Idempotency-Key', key())
      .send({ reason: 'Integration test record', ...body });
  const confirm = (by: Person, id: string, body: Record<string, unknown> = {}) =>
    http()
      .post(`/api/v1/admin/office-cash/records/${id}/confirm`)
      .set(by.auth)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: 1, ...body });
  const reject = (by: Person, id: string) =>
    http()
      .post(`/api/v1/admin/office-cash/records/${id}/reject`)
      .set(by.auth)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: 1, reason: 'Not correct' });
  const overview = async (marketId: string) =>
    (
      await http()
        .get(`/api/v1/admin/office-cash/overview?marketId=${marketId}`)
        .set(b.auth)
        .expect(200)
    ).body.data;
  const balances = async (marketId: string) => (await overview(marketId)).balances;

  type Response = { status: number; body: { data?: { id: string }; error?: { code: string } } };
  const outcome = (r: Response) => [r.status, r.body.error?.code];
  function idOf(r: Response): string {
    expect(outcome(r)).toEqual([201, undefined]);
    return r.body.data!.id;
  }
  /** Recorded by `a`, confirmed by `b`. */
  async function done(body: Record<string, unknown>, confirmation: Record<string, unknown> = {}) {
    const id = idOf(await propose(a, body));
    const confirmed = await confirm(b, id, confirmation);
    expect(outcome(confirmed)).toEqual([200, undefined]);
    return id;
  }
  /** Office cash arrives from the company books (D-173g). */
  async function fund(marketId: string, amountMinor: string) {
    return done({
      type: 'COMPANY_TRANSFER',
      marketId,
      amountMinor,
      direction: 'IN',
      moneyPlace: 'OFFICE',
      bankReference: 'BOOKS-1',
      evidenceFileId: await evidence(a),
    });
  }
  const deposit = (marketId: string, amountMinor: string) => ({
    type: 'BANK_DEPOSIT',
    marketId,
    amountMinor,
  });
  async function bankConfirms(id: string, received: string, returned = '0') {
    return confirm(b, id, {
      bankReceivedMinor: received,
      returnedMinor: returned,
      bankReference: 'SLIP-1',
      evidenceFileId: await evidence(b),
    });
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    a = await person();
    b = await person();
    c = await person();
  });

  afterAll(async () => {
    await app.close();
  });

  it('is off until the market enables it, and only finance may use it', async () => {
    const geo = await market(null);
    expect(outcome(await propose(a, deposit(geo.marketId, '100')))).toEqual([
      422,
      'OFFICE_CASH_DISABLED',
    ]);
    const support = await person('SUPPORT');
    expect((await propose(support, deposit(geo.marketId, '100'))).status).toBe(403);
    const off = await overview(geo.marketId);
    expect(Object.values(off.enabled).some(Boolean)).toBe(false);
  });

  it('bank deposit: in transit until another person confirms the bank; short is held, then reviewed', async () => {
    const geo = await market();
    const m = geo.marketId;
    await fund(m, '100000');
    expect(outcome(await propose(a, deposit(m, '100001')))).toEqual([
      422,
      'OFFICE_CASH_INSUFFICIENT',
    ]);
    const id = idOf(await propose(a, deposit(m, '40000')));
    expect(await balances(m)).toMatchObject({
      platformCash: '60000',
      cashInTransit: '40000',
      bankClearing: '0',
    });
    expect(outcome(await confirm(a, id))).toEqual([403, 'FOUR_EYES_REQUIRED']);
    expect(outcome(await reject(b, id))).toEqual([422, 'DEPOSIT_NOT_REJECTABLE']);
    expect((await confirm(b, id)).status).toBe(400);
    expect(outcome(await bankConfirms(id, '40000', '1'))).toEqual([
      422,
      'DEPOSIT_COUNT_ABOVE_SENT',
    ]);
    expect(outcome(await bankConfirms(id, '30000', '5000'))).toEqual([200, undefined]);
    expect(await balances(m)).toMatchObject({
      platformCash: '65000',
      cashInTransit: '0',
      bankClearing: '30000',
      officeCashSuspense: '5000',
    });
    expect((await overview(m)).shortages).toEqual([
      expect.objectContaining({ recordId: id, amountMinor: '5000' }),
    ]);

    const review = { type: 'SHORTAGE_RESOLUTION', marketId: m, parentId: id, resolution: 'LOSS' };
    const resolution = await done(review);
    expect((await balances(m)).officeCashSuspense).toBe('0');
    expect(outcome(await propose(a, review))).toEqual([409, 'OFFICE_CASH_REVIEW_EXISTS']);
    // The deposit cannot be undone while the review stands.
    const undoDeposit = { type: 'REVERSAL', marketId: m, parentId: id };
    expect(outcome(await propose(a, undoDeposit))).toEqual([409, 'OFFICE_CASH_HAS_DEPENDENTS']);
    // A wrong review is corrected by reversing entries, and the shortage can be reviewed again.
    await done({ type: 'REVERSAL', marketId: m, parentId: resolution });
    expect((await balances(m)).officeCashSuspense).toBe('5000');
    await done(review);
    expect((await balances(m)).officeCashSuspense).toBe('0');
    const reversal = await prisma.officeCashRecord.findFirstOrThrow({
      where: { marketId: m, type: 'REVERSAL' },
    });
    expect(outcome(await propose(a, { ...undoDeposit, parentId: reversal.id }))).toEqual([
      422,
      'OFFICE_CASH_NOT_REVERSIBLE',
    ]);

    const bankCharge = {
      type: 'BANK_CHARGE',
      marketId: m,
      bankReference: 'FEE-9',
      evidenceFileId: await evidence(a),
    };
    expect(
      outcome(await confirm(b, idOf(await propose(a, { ...bankCharge, amountMinor: '30001' })))),
    ).toEqual([422, 'OFFICE_CASH_BALANCE_TOO_LOW']);
    await done({ ...bankCharge, amountMinor: '250' });
    expect((await balances(m)).bankClearing).toBe('29750');

    const link = await http()
      .get(`/api/v1/admin/office-cash/records/${id}/evidence?which=DECISION`)
      .set(b.auth)
      .expect(200);
    expect(link.body.data.url).toContain('office-cash-evidence');
  });

  it('two deposits at once never take more than the office holds', async () => {
    const { marketId: m } = await market();
    await fund(m, '100000');
    const results = await Promise.all([
      propose(a, deposit(m, '70000')),
      propose(b, deposit(m, '70000')),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await balances(m)).platformCash).toBe('30000');
  });

  it('office count: short becomes a loss or an employee debt, over is held and never income', async () => {
    const { marketId: m } = await market();
    await fund(m, '50000');
    const short = idOf(
      await propose(a, { type: 'OFFICE_COUNT', marketId: m, countedMinor: '48000' }),
    );
    expect(
      outcome(await propose(b, { type: 'OFFICE_COUNT', marketId: m, countedMinor: '1' })),
    ).toEqual([409, 'OFFICE_COUNT_OPEN']);
    expect(outcome(await confirm(b, short))).toEqual([200, undefined]);
    expect(await balances(m)).toMatchObject({ platformCash: '48000', officeCashSuspense: '2000' });

    const employee = c;
    const debt = {
      type: 'SHORTAGE_RESOLUTION',
      marketId: m,
      parentId: short,
      resolution: 'EMPLOYEE_DEBT',
      employeeId: employee.id,
    };
    expect((await propose(a, debt)).status).toBe(400); // no proof of fault
    expect(
      outcome(await propose(employee, { ...debt, evidenceFileId: await evidence(employee) })),
    ).toEqual([403, 'OFFICE_CASH_OWN_RECORD']);
    const id = idOf(await propose(a, { ...debt, evidenceFileId: await evidence(a) }));
    expect(outcome(await confirm(employee, id))).toEqual([403, 'OFFICE_CASH_OWN_RECORD']);
    expect(outcome(await confirm(b, id))).toEqual([200, undefined]);
    expect(await balances(m)).toMatchObject({
      officeCashSuspense: '0',
      employeeReceivable: '2000',
    });

    // A matching count posts nothing.
    await done({ type: 'OFFICE_COUNT', marketId: m, countedMinor: '48000' });
    // A count is stale once cash moved.
    const stale = idOf(
      await propose(a, { type: 'OFFICE_COUNT', marketId: m, countedMinor: '47000' }),
    );
    await done(deposit(m, '1000'), {
      bankReceivedMinor: '1000',
      returnedMinor: '0',
      bankReference: 'SLIP-2',
      evidenceFileId: await evidence(b),
    });
    expect(outcome(await confirm(b, stale))).toEqual([409, 'OFFICE_COUNT_STALE']);
    expect(outcome(await reject(b, stale))).toEqual([200, undefined]);

    const over = await done({ type: 'OFFICE_COUNT', marketId: m, countedMinor: '50000' });
    const held = await overview(m);
    expect(held.balances).toMatchObject({ platformCash: '50000', overageHeld: '3000' });
    expect(held.transferLimit.resultMinor).toBe('0');

    const release = async (amountMinor: string) => ({
      type: 'OVERAGE_RETURN',
      marketId: m,
      parentId: over,
      amountMinor,
      beneficiary: 'The owner of the money',
      evidenceFileId: await evidence(a),
    });
    expect(outcome(await propose(a, await release('3001')))).toEqual([
      422,
      'OFFICE_CASH_ABOVE_HELD',
    ]);
    const both = await Promise.all([
      propose(a, await release('2000')),
      propose(a, await release('2000')),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    const paid = both.find((r) => r.status === 201)!.body.data.id as string;
    expect(outcome(await confirm(b, paid))).toEqual([200, undefined]);
    expect(await balances(m)).toMatchObject({ platformCash: '48000', overageHeld: '1000' });
  });

  it('one record is confirmed once, even by two people at the same moment', async () => {
    const { marketId: m } = await market();
    await fund(m, '10000');
    const id = idOf(await propose(a, { type: 'OFFICE_COUNT', marketId: m, countedMinor: '9000' }));
    const results = await Promise.all([confirm(b, id), confirm(c, id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await balances(m)).officeCashSuspense).toBe('1000');
  });

  it('the database keeps two people, forward-only rows and no deletion', async () => {
    const { marketId: m } = await market();
    const id = await fund(m, '1000');
    const open = idOf(await propose(a, deposit(m, '100')));
    const sql = (text: string, ...values: unknown[]) => prisma.$executeRawUnsafe(text, ...values);
    await expect(sql(`DELETE FROM office_cash_records WHERE id = $1::uuid`, id)).rejects.toThrow(
      /never deleted|permission/,
    );
    await expect(
      sql(`UPDATE office_cash_records SET reason = 'changed' WHERE id = $1::uuid`, id),
    ).rejects.toThrow(/final/);
    await expect(
      sql(`UPDATE office_cash_records SET amount_minor = 1 WHERE id = $1::uuid`, open),
    ).rejects.toThrow();
    await expect(
      sql(
        `UPDATE office_cash_records SET status = 'CONFIRMED', decided_by = proposed_by,
                decided_at = now() WHERE id = $1::uuid`,
        open,
      ),
    ).rejects.toThrow();
    await expect(sql(`TRUNCATE office_cash_records`)).rejects.toThrow();
  });

  /** A cash order delivered in its own market, with the courier holding what was collected. */
  async function delivered() {
    const priced = await orders.pricedShop(ops);
    const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    const act = (path: string, body: object = {}) =>
      http().post(path).set(courier.auth).set('Idempotency-Key', key()).send(body).expect(200);
    await act(`/api/v1/courier/offers/${offer.id}/accept`);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(`/api/v1/courier/deliveries/${delivery.id}/${step}`);
    }
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
    const due = order.payableMinor;
    await act(`/api/v1/courier/deliveries/${delivery.id}/delivered`, {
      collectedMinor: due.toString(),
    });
    const m = priced.geo.marketId;
    await orders.setPolicy(a.auth, 'accounting.office_cash', 'MARKET', m, ALL_FLOWS);
    return { marketId: m, courierId: courier.userId, due };
  }
  const close = (courierId: string, counted: bigint, held: bigint) =>
    http()
      .post(`/api/v1/admin/couriers/${courierId}/cash/close`)
      .set(a.auth)
      .send({
        countedMinor: counted.toString(),
        expectedHeldMinor: held.toString(),
        reason: 'Counted at the office',
      })
      .expect(200);
  const decide = (by: Person, id: string, step: string, body: object = {}) =>
    http().post(`/api/v1/admin/cash-discrepancies/${id}/${step}`).set(by.auth).send(body);

  it('a courier brings missing cash before the review, then repays the reviewed debt', async () => {
    const t = await delivered();
    const m = t.marketId;
    const courierId = t.courierId;
    const extra = { type: 'EXTRA_CASH', marketId: m, courierId, amountMinor: '500' };
    expect(outcome(await propose(a, extra))).toEqual([422, 'OFFICE_CASH_HAND_IN_FIRST']);
    await close(courierId, t.due - 20000n, t.due);
    const d = await prisma.cashDiscrepancy.findFirstOrThrow({ where: { courierId } });
    const bring = {
      type: 'SHORTAGE_PAYMENT',
      marketId: m,
      discrepancyId: d.id,
      amountMinor: '8000',
    };
    expect(outcome(await propose(a, { ...bring, amountMinor: '20001' }))).toEqual([
      422,
      'OFFICE_CASH_ABOVE_MISSING',
    ]);
    const payment = idOf(await propose(a, bring));
    // The review waits while cash is being recorded.
    const early = await decide(b, d.id, 'propose', {
      resolution: 'COURIER_RESPONSIBLE',
      reason: 'Lost by the courier',
    });
    expect(outcome(early)).toEqual([409, 'CASH_PAYMENT_PENDING']);
    expect(outcome(await confirm(b, payment))).toEqual([200, undefined]);
    expect((await overview(m)).courierShortages).toEqual([
      expect.objectContaining({ discrepancyId: d.id, remainingMinor: '12000' }),
    ]);
    await decide(b, d.id, 'propose', {
      resolution: 'COURIER_RESPONSIBLE',
      reason: 'Lost by the courier',
    }).expect(200);
    await decide(c, d.id, 'approve').expect(200);
    const owed = async () => {
      const rows = await http()
        .get(
          `/api/v1/admin/accounting/ledger-reports/balances/receivables?marketId=${m}&asOf=${new Date(Date.now() + 60_000).toISOString()}`,
        )
        .set(b.auth)
        .expect(200);
      return JSON.stringify(rows.body.data);
    };
    expect(await owed()).toContain('12000');
    // The review is done: cash can no longer be taken back from the shortage.
    expect(outcome(await propose(a, { type: 'REVERSAL', marketId: m, parentId: payment }))).toEqual(
      [409, 'DISCREPANCY_STATE_CONFLICT'],
    );

    const repay = { type: 'DEBT_REPAYMENT', marketId: m, courierId };
    expect(outcome(await propose(a, { ...repay, amountMinor: '12001' }))).toEqual([
      422,
      'OFFICE_CASH_ABOVE_DEBT',
    ]);
    const [first, second] = await Promise.all([
      propose(a, { ...repay, amountMinor: '12000' }),
      propose(b, { ...repay, amountMinor: '12000' }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 422]);
    const winner = first.status === 201 ? first : second;
    const by = first.status === 201 ? b : a;
    expect(outcome(await confirm(by, winner.body.data.id as string))).toEqual([200, undefined]);
    expect(await owed()).not.toContain('12000');

    // Extra cash, now that nothing is held: held as a liability, then paid back.
    const received = await done(extra);
    expect((await balances(m)).extraCashHeld).toBe('500');
    await done({
      type: 'EXTRA_CASH_RETURN',
      marketId: m,
      parentId: received,
      amountMinor: '500',
      beneficiary: 'The courier',
      evidenceFileId: await evidence(a),
    });
    expect((await balances(m)).extraCashHeld).toBe('0');
  });

  it('when the courier brings the whole shortage, the review posts nothing more', async () => {
    const t = await delivered();
    await close(t.courierId, t.due - 3000n, t.due);
    const d = await prisma.cashDiscrepancy.findFirstOrThrow({
      where: { courierId: t.courierId },
    });
    await done({
      type: 'SHORTAGE_PAYMENT',
      marketId: t.marketId,
      discrepancyId: d.id,
      amountMinor: '3000',
    });
    await decide(b, d.id, 'propose', {
      resolution: 'WRITE_OFF',
      reason: 'All of it was found',
    }).expect(200);
    await decide(c, d.id, 'approve').expect(200);
    expect(
      await prisma.ledgerTransaction.count({
        where: { sourceId: d.id, kind: 'cash.discrepancy_resolved' },
      }),
    ).toBe(0);
    const trial = await http()
      .get(
        `/api/v1/admin/accounting/trial-balance?marketId=${t.marketId}&currency=YER&asOf=${new Date(Date.now() + 60_000).toISOString()}`,
      )
      .set(b.auth)
      .expect(200);
    const accounts = trial.body.data.accounts as { code: string; balanceMinor?: string }[];
    expect(accounts.some((x) => x.code === 'expense_cash_loss')).toBe(false);
  });

  it('only the earned money that is owed to nobody moves to the company books, once', async () => {
    const t = await delivered();
    const m = t.marketId;
    await close(t.courierId, t.due, t.due);
    const figures = (await overview(m)).transferLimit;
    const limit = BigInt(figures.limitMinor);
    const free = BigInt(figures.moneyMinor) - BigInt(figures.owedMinor);
    expect(limit).toBeGreaterThan(0n);
    expect(limit).toBeLessThanOrEqual(free);
    const out = async (by: Person, amount: bigint) =>
      propose(by, {
        type: 'COMPANY_TRANSFER',
        marketId: m,
        amountMinor: amount.toString(),
        direction: 'OUT',
        moneyPlace: 'OFFICE',
        bankReference: 'BOOKS-OUT',
        evidenceFileId: await evidence(by),
      });
    expect(outcome(await out(a, limit + 1n))).toEqual([422, 'COMPANY_TRANSFER_ABOVE_LIMIT']);
    const one = idOf(await out(a, limit));
    const two = idOf(await out(a, limit));
    const results = await Promise.all([confirm(b, one), confirm(c, two)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect((await overview(m)).transferLimit.limitMinor).toBe('0');
  });

  it('no sequence of records takes a custody or held-money account below zero', async () => {
    const { marketId: m } = await market();
    // A fixed seed: a failure repeats.
    let seed = 20_261_230;
    const next = (n: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % n;
    };
    const amount = () => String(100 * (1 + next(60)));
    const pending: { id: string; type: string; amountMinor: string }[] = [];
    const confirmed: string[] = [];
    await fund(m, '20000');
    const start = async (body: Record<string, unknown>) => {
      const r = await propose(a, body);
      expect([201, 409, 422]).toContain(r.status);
      if (r.status === 201) pending.push(r.body.data);
    };
    const bank = async () => ({
      type: 'BANK_CHARGE',
      marketId: m,
      amountMinor: amount(),
      bankReference: 'FEE',
      evidenceFileId: await evidence(a),
    });
    const transfer = async () => ({
      type: 'COMPANY_TRANSFER',
      marketId: m,
      amountMinor: amount(),
      direction: next(2) ? 'IN' : 'OUT',
      moneyPlace: next(2) ? 'OFFICE' : 'BANK',
      bankReference: 'BOOKS',
      evidenceFileId: await evidence(a),
    });
    for (let step = 0; step < 80; step++) {
      const choice = next(10);
      if (choice === 0) await start(deposit(m, amount()));
      else if (choice === 1) {
        await start({ type: 'OFFICE_COUNT', marketId: m, countedMinor: amount() });
      } else if (choice === 2) await start(await bank());
      else if (choice === 3) await start(await transfer());
      else if (choice === 4 && confirmed.length) {
        const parentId = confirmed[next(confirmed.length)]!;
        await start({ type: 'REVERSAL', marketId: m, parentId });
      } else if (pending.length) {
        const [record] = pending.splice(next(pending.length), 1) as [(typeof pending)[number]];
        const r =
          record.type === 'BANK_DEPOSIT'
            ? await bankConfirms(record.id, next(2) ? record.amountMinor : '100', '0')
            : await confirm(b, record.id);
        expect([200, 409, 422]).toContain(r.status);
        if (r.status === 200) confirmed.push(record.id);
      }
      for (const [name, value] of Object.entries(await balances(m))) {
        expect([step, name, BigInt(value as string) >= 0n]).toEqual([step, name, true]);
      }
    }
    expect(confirmed.length).toBeGreaterThan(10);
  });

  it('the existing reports show the new accounts, in both languages and every file format', async () => {
    const { marketId: m } = await market();
    await fund(m, '90000');
    await done({ type: 'OFFICE_COUNT', marketId: m, countedMinor: '88000' });
    idOf(await propose(a, deposit(m, '30000')));
    const get = (path: string) => http().get(`/api/v1/admin/accounting/${path}`).set(b.auth);
    const asOf = new Date(Date.now() + 60_000).toISOString();

    const trial = await get(`trial-balance?marketId=${m}&currency=YER&asOf=${asOf}`).expect(200);
    const trialText = JSON.stringify(trial.body.data);
    for (const account of ['cash_in_transit', 'office_cash_suspense', 'company_books_account']) {
      expect(trialText).toContain(account);
    }
    const custody = await get(`ledger-reports/balances/custody?marketId=${m}&asOf=${asOf}`).expect(
      200,
    );
    expect(JSON.stringify(custody.body.data)).toContain('cash_in_transit');
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const suspense = await get(
      `ledger-reports/suspense?marketId=${m}&from=${from}&to=${asOf}`,
    ).expect(200);
    expect(JSON.stringify(suspense.body.data)).toContain('office_cash_suspense');
    const position = await get(
      `ledger-reports/financial-position?marketId=${m}&asOf=${asOf}`,
    ).expect(200);
    expect(JSON.stringify(position.body.data)).toContain('cash_in_transit');

    for (const [language, name] of [
      ['en', 'Cash in transit to the bank'],
      ['ar', 'نقد في الطريق'],
    ] as const) {
      for (const format of ['xlsx', 'docx', 'pdf']) {
        const file = await get(
          `report-documents/trial-balance/file?marketId=${m}&asOf=${asOf}&format=${format}&language=${language}`,
        )
          .buffer()
          .parse((res, done_) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => done_(null, Buffer.concat(chunks)));
          })
          .expect(200);
        const bytes = file.body as Buffer;
        expect(bytes.length).toBeGreaterThan(1000);
        if (format !== 'pdf') {
          const parts = unzip(bytes);
          const text = [...parts.values()].map((p) => p.toString()).join('');
          expect(text).toContain(name);
        }
      }
    }
  });
});
