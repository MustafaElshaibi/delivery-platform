import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { parseEnv } from '../../src/config/env.js';
import { productionPostingGate } from '../../src/modules/ledger/application/production-posting-gate.js';
import {
  POSTING_RULE_GATE,
  type PostingRuleGate,
} from '../../src/modules/ledger/application/posting.service.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import pg from 'pg';
import { assertClaimRefundsEnabled } from '../../src/modules/claims/application/claim-decisions.service.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PayoutDestinationService } from '../../src/modules/settlement/application/payout-destination.service.js';
import { PayoutService } from '../../src/modules/settlement/application/payout.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-PAYMENT-009 (D-074i, D-074j, D-074n, D-173i to D-173l) against real PostgreSQL and Redis:
 * claims for wrong or missing items of delivered cash orders, their two-person decision, the cash
 * refund it creates and its DEVELOPMENT posting rules (no accountant review).
 *
 * The order of these tests: 2 × 1,200.00 + 500.00 delivery = 2,900.00 YER, commission 10%.
 */
describe('Item claims (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let support: Auth;
  let financeA: Auth;
  let financeB: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  // Nothing is refused, except while a test puts the posting gate in production (D-055).
  const production = productionPostingGate('production');
  let inProduction = false;
  const gate: PostingRuleGate = {
    allows: (rule, marketId) => !inProduction || production.allows(rule, marketId),
  };
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const UNIT = 120_000n;
  const FEE = 50_000n;

  const post = (auth: Auth, path: string, body: object, idem = key()) =>
    http().post(`/api/v1${path}`).set(auth).set('Idempotency-Key', idem).send(body);
  const get = (auth: Auth, path: string) => http().get(`/api/v1${path}`).set(auth);
  const userId = async (auth: Auth) => (await get(auth, '/me').expect(200)).body.data.id as string;
  const code = (res: { status: number; body: { error?: { code: string } } }) => [
    res.status,
    res.body.error?.code,
  ];

  interface Delivered {
    orderId: string;
    customer: Auth;
    customerId: string;
    courier: { auth: Auth; userId: string };
    owner: Auth;
    storeId: string;
    merchantId: string;
    marketId: string;
    itemId: string;
    payable: bigint;
  }

  const POLICY = {
    enabled: true,
    foodWindowHours: 24,
    otherWindowHours: 72,
    answerWindowHours: 12,
  };
  const setClaims = (marketId: string, value: object | null) =>
    orders.setPolicy(financeA, 'orders.item_claims', 'MARKET', marketId, value);

  /** A delivered cash order of two units in its own market, claims switched on. */
  async function delivered(options: { policy?: object | null; over?: bigint } = {}) {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId, { quantity: 2 });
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
      await post(courier.auth, `/courier/deliveries/${delivery.id}/${step}`, {}).expect(200);
    }
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: placed.orderId },
      include: { items: true },
    });
    const collected = order.payableMinor + (options.over ?? 0n);
    await post(courier.auth, `/courier/deliveries/${delivery.id}/delivered`, {
      collectedMinor: collected.toString(),
    }).expect(200);
    await post(financeA, `/admin/couriers/${courier.userId}/cash/close`, {
      countedMinor: collected.toString(),
      expectedHeldMinor: collected.toString(),
    }).expect(200);
    if (options.policy !== null) {
      await setClaims(priced.geo.marketId, options.policy ?? POLICY);
    }
    const t: Delivered = {
      orderId: placed.orderId,
      customer: placed.customer.auth,
      customerId: await userId(placed.customer.auth),
      courier: { auth: courier.auth, userId: courier.userId },
      owner: priced.shop.owner,
      storeId: priced.shop.storeId,
      merchantId: order.merchantId,
      marketId: priced.geo.marketId,
      itemId: order.items[0]!.id,
      payable: order.payableMinor,
    };
    return t;
  }

  /** A finished private upload of `auth` (the bytes are not needed here). */
  async function upload(
    auth: Auth,
    purpose: 'ITEM_CLAIM_PHOTO' | 'REFUND_EVIDENCE' | 'OFFICE_CASH_EVIDENCE',
  ) {
    const owner = await userId(auth);
    const id = randomUUID();
    await prisma.storedFile.create({
      data: {
        id,
        purpose,
        isPublic: false,
        status: 'READY',
        objectKey: `item-claim-photos/${id}.png`,
        contentType: 'image/png',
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

  const claim = async (t: Delivered, quantity = 1, extra: Record<string, unknown> = {}) =>
    post(t.customer, `/orders/${t.orderId}/claims`, {
      kind: 'MISSING',
      note: 'It was not in the bag',
      photoFileId: await upload(t.customer, 'ITEM_CLAIM_PHOTO'),
      items: [{ orderItemId: t.itemId, quantity }],
      ...extra,
    });
  const opened = async (t: Delivered, quantity = 1) =>
    (await claim(t, quantity).then((r) => (expect(r.status).toBe(201), r))).body.data.id as string;

  async function answerBoth(t: Delivered, claimId: string) {
    await post(t.owner, `/merchant/stores/${t.storeId}/claims/${claimId}/answer`, {
      response: 'AGREE',
    }).expect(200);
    await post(t.courier.auth, `/courier/claims/${claimId}/answer`, {
      response: 'UNSURE',
      note: 'The bag was sealed',
    }).expect(200);
  }

  const propose = (auth: Auth, claimId: string, result: string, extra: object = {}) =>
    post(auth, `/admin/claims/${claimId}/proposals`, {
      result,
      note: 'Checked the photo',
      ...extra,
    });
  const approve = (auth: Auth, proposalId: string) =>
    post(auth, `/admin/claim-proposals/${proposalId}/approve`, {});

  interface Staff {
    status: string;
    refundId: string | null;
    refundState: string | null;
    proposals: Record<string, string>[];
  }
  const openProposal = (body: { data: Staff }) =>
    body.data.proposals.find((p) => p['status'] === 'PROPOSED')!['id']!;

  /** Answered, proposed by one finance user, approved by the other. */
  async function decide(t: Delivered, claimId: string, result: string, extra: object = {}) {
    const proposed = await propose(financeA, claimId, result, extra).expect(201);
    return (await approve(financeB, openProposal(proposed.body)).expect(200)).body.data as Staff;
  }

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
  const balances = async (marketId: string) => ({
    store: await balance('merchant_payable', marketId),
    commission: await balance('revenue_commission', marketId),
    owed: await balance('refunds_payable', marketId),
    expense: await balance('expense_customer_refunds', marketId),
  });

  async function pay(refundId: string) {
    const recorded = await post(financeA, `/admin/refunds/${refundId}/disbursement`, {
      channel: 'BANK_TRANSFER',
      evidenceFileId: await upload(financeA, 'REFUND_EVIDENCE'),
    }).expect(201);
    await post(financeB, `/admin/refund-disbursements/${recorded.body.data.id}/confirm`, {
      expectedVersion: 0,
    }).expect(200);
  }

  /** Lets the time to answer pass (only the owner of the table can move it). */
  async function endAnswerTime(claimId: string) {
    const url = new URL(process.env.MIGRATION_DATABASE_URL!);
    url.search = '';
    const owner = new pg.Client({ connectionString: url.toString() });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query('ALTER TABLE item_claims DISABLE TRIGGER item_claims_guard');
      await owner.query(
        "UPDATE item_claims SET answers_due_at = now() - interval '1 minute' WHERE id = $1",
        [claimId],
      );
      await owner.query('ALTER TABLE item_claims ENABLE TRIGGER item_claims_guard');
      await owner.query('COMMIT');
    } finally {
      await owner.end();
    }
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(POSTING_RULE_GATE)
      .useValue(gate)
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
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
    financeA = await world.staff('FINANCE');
    financeB = await world.staff('FINANCE');
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  it('is off until a market switches it on', async () => {
    const t = await delivered({ policy: null });
    const view = await get(t.customer, `/orders/${t.orderId}/claims`).expect(200);
    expect(view.body.data).toMatchObject({ canClaim: false, reason: 'NOT_OFFERED', claims: [] });
    expect(code(await claim(t))).toEqual([409, 'CLAIM_NOT_OFFERED']);
    await setClaims(t.marketId, { ...POLICY, enabled: false });
    expect(code(await claim(t))).toEqual([409, 'CLAIM_NOT_OFFERED']);
  });

  it('store at fault: the store bears the item less commission, and it is paid back', async () => {
    const t = await delivered();
    const view = await get(t.customer, `/orders/${t.orderId}/claims`).expect(200);
    expect(view.body.data).toMatchObject({
      canClaim: true,
      reason: null,
      items: [{ orderItemId: t.itemId, quantity: 2, claimableQuantity: 2 }],
    });
    const before = await balances(t.marketId);
    const claimId = await opened(t);

    // The courier sees the items only; the store no customer.
    const courier = (await get(t.courier.auth, '/courier/claims').expect(200)).body.data[0];
    expect(courier).toMatchObject({ id: claimId, items: [{ quantity: 1 }] });
    expect(JSON.stringify(courier)).not.toMatch(/amountMinor|note|photo|customer/i);
    const store = await get(t.owner, `/merchant/stores/${t.storeId}/claims`).expect(200);
    expect(store.body.data[0]).toMatchObject({ id: claimId, note: 'It was not in the bag' });
    expect(JSON.stringify(store.body.data)).not.toContain(t.customerId);

    expect(code(await propose(financeA, claimId, 'STORE_AT_FAULT'))).toEqual([
      409,
      'CLAIM_AWAITING_ANSWERS',
    ]);
    await answerBoth(t, claimId);
    expect(
      code(
        await post(t.owner, `/merchant/stores/${t.storeId}/claims/${claimId}/answer`, {
          response: 'DISAGREE',
        }),
      ),
    ).toEqual([409, 'CLAIM_ALREADY_ANSWERED']);

    const proposed = await propose(financeA, claimId, 'STORE_AT_FAULT').expect(201);
    expect(proposed.body.data.proposals[0]).toMatchObject({
      amountMinor: UNIT.toString(),
      merchantDebitMinor: '108000',
      commissionMinor: '12000',
      expenseMinor: '0',
    });
    const proposalId = openProposal(proposed.body);
    expect(code(await approve(financeA, proposalId))).toEqual([403, 'FOUR_EYES_REQUIRED']);
    // Nothing is in the books before the second person.
    expect(await balances(t.marketId)).toEqual(before);
    const decided = (await approve(financeB, proposalId).expect(200)).body.data as Staff;
    expect(decided).toMatchObject({ status: 'DECIDED', refundState: 'WAITING' });

    const after = await balances(t.marketId);
    expect(before.store - after.store).toBe(108_000n);
    expect(before.commission - after.commission).toBe(12_000n);
    expect(after.owed - before.owed).toBe(UNIT);
    expect(after.expense).toBe(before.expense);
    expect(
      await prisma.refund.findUniqueOrThrow({ where: { id: decided.refundId! } }),
    ).toMatchObject({ method: 'CASH', liability: 'ITEM_CLAIM', amountMinor: UNIT });

    await pay(decided.refundId!);
    const mine = await get(t.customer, `/orders/${t.orderId}/claims`).expect(200);
    expect(mine.body.data.claims[0]).toMatchObject({
      result: 'STORE_AT_FAULT',
      refundAmountMinor: UNIT.toString(),
      refundState: 'PAID',
    });
    expect((await balances(t.marketId)).owed).toBe(before.owed);
  });

  it('the whole order returns the fee; platform at fault books an expense, not the store', async () => {
    const t = await delivered();
    const before = await balances(t.marketId);
    const claimId = await opened(t, 2);
    await answerBoth(t, claimId);
    const decided = await decide(t, claimId, 'PLATFORM_AT_FAULT');
    const after = await balances(t.marketId);
    expect(after.expense - before.expense).toBe(2n * UNIT + FEE);
    expect(after.owed - before.owed).toBe(2n * UNIT + FEE);
    expect(after.store).toBe(before.store);
    expect(after.commission).toBe(before.commission);

    // The courier is reviewed by two people, and charged nothing.
    const courierBefore = await balance('courier_payable', t.marketId);
    const review = await post(ops, `/admin/claims/${claimId}/courier-reviews`, {
      finding: 'AT_FAULT',
      note: 'Bag was opened',
    }).expect(201);
    const reviewId = review.body.data.courierReviews[0].id as string;
    expect(code(await post(ops, `/admin/claim-courier-reviews/${reviewId}/confirm`, {}))).toEqual([
      403,
      'FOUR_EYES_REQUIRED',
    ]);
    await post(support, `/admin/claim-courier-reviews/${reviewId}/confirm`, {}).expect(200);
    expect(await balance('courier_payable', t.marketId)).toBe(courierBefore);
    expect(decided.refundId).not.toBeNull();
  });

  it('not proved and unknown cause book nothing; goodwill needs the owner’s limit', async () => {
    const t = await delivered();
    const before = await balances(t.marketId);
    const first = await opened(t);
    await answerBoth(t, first);
    const notProved = await decide(t, first, 'NOT_PROVED');
    expect(notProved).toMatchObject({ status: 'DECIDED', refundId: null });
    expect(await balances(t.marketId)).toEqual(before);

    const second = await opened(t);
    await answerBoth(t, second);
    expect(code(await propose(financeA, second, 'CAUSE_UNKNOWN', { goodwill: true }))).toEqual([
      409,
      'GOODWILL_NOT_SET',
    ]);
    await setClaims(t.marketId, {
      ...POLICY,
      goodwillLimit: { amountMinor: '50000', currency: 'YER' },
    });
    const goodwill = await decide(t, second, 'CAUSE_UNKNOWN', { goodwill: true });
    expect(goodwill.refundId).not.toBeNull();
    const after = await balances(t.marketId);
    expect(after.expense - before.expense).toBe(50_000n);
    expect(after.store).toBe(before.store);
  });

  it('refuses a second claim of the same units, a stranger and a late claim', async () => {
    const t = await delivered();
    const stranger = await world.customer();
    expect(code(await get(stranger.auth, `/orders/${t.orderId}/claims`))).toEqual([
      404,
      'ORDER_NOT_FOUND',
    ]);
    const stolen = await post(stranger.auth, `/orders/${t.orderId}/claims`, {
      kind: 'WRONG',
      photoFileId: await upload(stranger.auth, 'ITEM_CLAIM_PHOTO'),
      items: [{ orderItemId: t.itemId, quantity: 1 }],
    });
    expect(code(stolen)).toEqual([404, 'ORDER_NOT_FOUND']);
    // Someone else's photo cannot be attached.
    expect(
      code(await claim(t, 1, { photoFileId: await upload(stranger.auth, 'ITEM_CLAIM_PHOTO') })),
    ).toEqual([422, 'EVIDENCE_NOT_ATTACHABLE']);
    expect(code(await claim(t, 3))).toEqual([409, 'ITEM_ALREADY_CLAIMED']);

    // Two claims for both units at once: one wins.
    const both = await Promise.all([claim(t, 2), claim(t, 2)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(code(await claim(t))).toEqual([409, 'CLAIM_NOTHING_LEFT']);

    // Another branch's member and another courier see nothing of it.
    const other = await delivered();
    const claimId = both.find((r) => r.status === 201)!.body.data.id as string;
    await get(other.owner, `/merchant/stores/${t.storeId}/claims`).expect(404);
    expect((await get(other.courier.auth, '/courier/claims').expect(200)).body.data).toEqual([]);
    await post(other.courier.auth, `/courier/claims/${claimId}/answer`, {
      response: 'AGREE',
    }).expect(404);
    await get(other.owner, `/merchant/stores/${other.storeId}/claims/${claimId}/photo`).expect(404);

    await prisma.$executeRaw`
      UPDATE orders SET closed_at = now() - interval '25 hours' WHERE id = ${other.orderId}::uuid`;
    expect(code(await claim(other))).toEqual([409, 'CLAIM_TOO_LATE']);
  });

  it('a silent store and courier do not block the decision', async () => {
    const t = await delivered();
    const claimId = await opened(t);
    expect((await get(financeA, `/admin/claims/${claimId}`)).body.data.readyToPropose).toBe(false);
    await endAnswerTime(claimId);
    expect((await get(financeA, `/admin/claims/${claimId}`)).body.data.readyToPropose).toBe(true);
    await propose(financeA, claimId, 'NOT_PROVED').expect(201);
  });

  it('an offer the customer never answered lapses with the time to answer', async () => {
    const t = await delivered();
    const claimId = await opened(t);
    await post(t.owner, `/merchant/stores/${t.storeId}/claims/${claimId}/replacement`, {}).expect(
      200,
    );
    const ready = async () =>
      (await get(financeA, `/admin/claims/${claimId}`)).body.data.readyToPropose as boolean;
    expect(await ready()).toBe(false);
    await endAnswerTime(claimId);
    expect(await ready()).toBe(true);
    await propose(financeA, claimId, 'STORE_AT_FAULT').expect(201);
  });

  it('one of two approvers wins', async () => {
    const t = await delivered();
    const claimId = await opened(t);
    await answerBoth(t, claimId);
    const proposed = await propose(support, claimId, 'STORE_AT_FAULT').expect(201);
    const proposalId = openProposal(proposed.body);
    // Support proposes but cannot approve.
    await approve(support, proposalId).expect(403);
    const results = await Promise.all([
      approve(financeA, proposalId),
      approve(financeB, proposalId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.refund.count({ where: { orderId: t.orderId, liability: 'ITEM_CLAIM' } }),
    ).toBe(1);
    expect((await balances(t.marketId)).owed).toBe(UNIT);
  });

  it('a claim racing the refund of a kept overpayment: both are owed, each once', async () => {
    const t = await delivered({ over: 10_000n });
    const claimId = await opened(t, 2);
    await answerBoth(t, claimId);
    const proposed = await propose(financeA, claimId, 'PLATFORM_AT_FAULT').expect(201);
    const cash = await post(support, `/admin/orders/${t.orderId}/cash-refund-requests`, {
      amountMinor: '10000',
      note: 'Courier kept the change',
    }).expect(201);
    const [a, b] = await Promise.all([
      approve(financeB, openProposal(proposed.body)),
      post(financeB, `/admin/refund-requests/${cash.body.data.id}/approve`, {
        expectedVersion: 0,
      }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    // Never more than was paid for the order, apart from the money kept above it.
    expect((await balances(t.marketId)).owed).toBe(2n * UNIT + FEE + 10_000n);
  });

  it('a replacement and a refund of the same item exclude each other', async () => {
    const t = await delivered();
    const claimId = await opened(t);
    await answerBoth(t, claimId);
    const storePath = `/merchant/stores/${t.storeId}/claims/${claimId}`;
    await post(t.owner, `${storePath}/replacement`, { note: 'Within the hour' }).expect(200);
    // Both answered, but the offer is still waiting for the customer.
    expect((await get(financeA, `/admin/claims/${claimId}`)).body.data.readyToPropose).toBe(false);
    expect(code(await propose(financeA, claimId, 'STORE_AT_FAULT'))).toEqual([
      409,
      'REPLACEMENT_PENDING',
    ]);
    const mine = `/orders/${t.orderId}/claims/${claimId}`;
    await post(t.customer, `${mine}/replacement-response`, { accept: true }).expect(200);
    await post(t.customer, `${mine}/replacement-received`, { received: true }).expect(200);
    expect(code(await propose(financeA, claimId, 'STORE_AT_FAULT'))).toEqual([
      409,
      'CLAIM_STATE_CONFLICT',
    ]);
    // The replaced unit cannot be claimed again.
    expect(code(await claim(t, 2))).toEqual([409, 'ITEM_ALREADY_CLAIMED']);
    expect(await prisma.refund.count({ where: { orderId: t.orderId } })).toBe(0);

    // Offered once; declined, the claim goes on.
    const next = await opened(t);
    await answerBoth(t, next);
    const nextStore = `/merchant/stores/${t.storeId}/claims/${next}`;
    await post(t.owner, `${nextStore}/replacement`, {}).expect(200);
    await post(t.customer, `/orders/${t.orderId}/claims/${next}/replacement-response`, {
      accept: false,
    }).expect(200);
    expect(code(await post(t.owner, `${nextStore}/replacement`, {}))).toEqual([
      409,
      'REPLACEMENT_ALREADY_OFFERED',
    ]);
    await propose(financeA, next, 'STORE_AT_FAULT').expect(201);
  });

  it('a statement built while the claim is approved takes the debit once', async () => {
    const t = await delivered();
    const claimId = await opened(t);
    await answerBoth(t, claimId);
    const proposed = await propose(financeA, claimId, 'STORE_AT_FAULT').expect(201);
    const builder = app.get(StatementBuilderService);
    const build = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return builder.requestManualRun({
        marketId: t.marketId,
        stream: 'MERCHANT',
        cutoffAt: new Date(),
        actorId: randomUUID(),
      });
    };
    const [approval] = await Promise.all([approve(financeB, openProposal(proposed.body)), build()]);
    expect(approval.status).toBe(200);
    // Approve what was built (the store is then "already paid"), and build again.
    for (const s of await prisma.settlementStatement.findMany({
      where: { partyId: t.merchantId },
      select: { id: true },
    })) {
      const [submitter, approver] = [randomUUID(), randomUUID()];
      await prisma.$executeRaw`
        UPDATE settlement_statements SET status = 'PENDING_APPROVAL',
          submitted_by = ${submitter}::uuid, submitted_at = now(), version = version + 1
        WHERE id = ${s.id}::uuid`;
      await prisma.$executeRaw`
        UPDATE settlement_statements SET status = 'APPROVED', approved_by = ${approver}::uuid,
          approved_at = now(), approved_hash = content_hash, version = version + 1
        WHERE id = ${s.id}::uuid`;
    }
    await build();
    const statements = await prisma.settlementStatement.findMany({
      where: { partyId: t.merchantId },
      select: { periodNetMinor: true },
    });
    // 2 × 1,200.00 less 10% commission, less the refunded unit less its commission.
    expect(statements.reduce((n, s) => n + s.periodNetMinor, 0n)).toBe(216_000n - 108_000n);
    const entries = await prisma.ledgerEntry.findMany({
      where: { account: { code: 'merchant_payable', ownerId: t.merchantId } },
      select: { id: true },
    });
    expect(
      await prisma.settlementEntryClaim.count({
        where: { ledgerEntryId: { in: entries.map((e) => e.id) } },
      }),
    ).toBe(entries.length);
  });

  it('a store already paid owes the amount, taken from what it earns next', async () => {
    const t = await delivered();
    await orders.setPolicy(financeA, 'settlement.payouts', 'MARKET', t.marketId, {
      methods: ['BANK_TRANSFER'],
      proposalExpiryHours: 72,
      feeBearer: 'PLATFORM',
    });
    const user = () => ({ userId: randomUUID() });
    const statementNow = async () => {
      await app.get(StatementBuilderService).requestManualRun({
        marketId: t.marketId,
        stream: 'MERCHANT',
        cutoffAt: new Date(),
        actorId: randomUUID(),
      });
      const s = await prisma.settlementStatement.findFirstOrThrow({
        where: { partyId: t.merchantId },
        orderBy: { id: 'desc' },
        omit: { periodStart: true },
      });
      for (const step of ['submit', 'approve'] as const) {
        const current = await prisma.settlementStatement.findUniqueOrThrow({
          where: { id: s.id },
          omit: { periodStart: true },
        });
        await app.get(StatementApprovalService)[step]({
          statementId: s.id,
          actorId: randomUUID(),
          expectedVersion: current.version,
          expectedHash: current.contentHash,
        });
      }
      return s;
    };

    // The sale is settled and paid to the store before anything is reported.
    const sale = await statementNow();
    expect(sale.periodNetMinor).toBe(216_000n);
    const payouts = app.get(PayoutService);
    const destinations = app.get(PayoutDestinationService);
    const destinationId = await prisma.$transaction((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'MERCHANT',
          partyId: t.merchantId,
          marketId: t.marketId,
          method: 'BANK_TRANSFER',
          details: { name: 'Test Holder', bankName: 'Test Bank', accountNumber: 'ACCT99887766' },
        },
        user(),
      ),
    );
    await prisma.$transaction((tx) => destinations.verify(tx, destinationId, user()));
    const payoutId = await prisma.$transaction((tx) =>
      payouts.prepare(
        tx,
        {
          partyType: 'MERCHANT',
          partyId: t.merchantId,
          marketId: t.marketId,
          method: 'BANK_TRANSFER',
          destinationId,
          amountMinor: 216_000n,
        },
        user(),
      ),
    );
    const at = () => prisma.settlementPayout.findUniqueOrThrow({ where: { id: payoutId } });
    const proposed = await at();
    await prisma.$transaction((tx) =>
      payouts.approve(
        tx,
        { payoutId, expectedVersion: proposed.version, expectedHash: proposed.approvalHash },
        user(),
      ),
    );
    const approved = await at();
    await prisma.$transaction((tx) =>
      payouts.markSent(
        tx,
        { payoutId, expectedVersion: approved.version, externalReference: 'REF-SENT' },
        user(),
      ),
    );
    const sentPayout = await at();
    await prisma.$transaction((tx) =>
      payouts.confirm(
        tx,
        { payoutId, expectedVersion: sentPayout.version, evidenceReference: 'BANK-LINE-1' },
        user(),
      ),
    );
    expect(await balance('merchant_payable', t.marketId)).toBe(0n);

    const claimId = await opened(t);
    await answerBoth(t, claimId);
    await decide(t, claimId, 'STORE_AT_FAULT');
    expect(await balance('merchant_payable', t.marketId)).toBe(-108_000n);
    const next = await statementNow();
    expect(next.id).not.toBe(sale.id);
    expect(next.periodNetMinor).toBe(-108_000n);
    // Nothing asks the store for money.
    expect(await prisma.settlementCollection.count({ where: { statementId: next.id } })).toBe(0);
  });

  /** The office cash records (T-SETTLEMENT-008), every flow on. */
  const useOfficeCash = (marketId: string) =>
    orders.setPolicy(financeA, 'accounting.office_cash', 'MARKET', marketId, {
      bankDeposits: true,
      officeCounts: true,
      debtRepayments: true,
      shortagePayments: true,
      extraCash: true,
      companyTransfers: true,
      bankCharges: true,
      bankName: 'Test Bank',
    });
  const officeRecord = (body: object) =>
    post(financeA, '/admin/office-cash/records', { reason: 'Item claim test', ...body }).expect(
      201,
    );
  const officeOverview = async (marketId: string) =>
    (await get(financeB, `/admin/office-cash/overview?marketId=${marketId}`).expect(200)).body.data;

  it('a cash handover needs that much in the office, and is paid once it is there', async () => {
    const t = await delivered();
    await useOfficeCash(t.marketId);
    // All the collected cash leaves for the bank: the office holds nothing.
    await officeRecord({
      type: 'BANK_DEPOSIT',
      marketId: t.marketId,
      amountMinor: t.payable.toString(),
    });
    const claimId = await opened(t);
    await answerBoth(t, claimId);
    const decided = await decide(t, claimId, 'STORE_AT_FAULT');
    const recorded = await post(financeA, `/admin/refunds/${decided.refundId!}/disbursement`, {
      channel: 'CASH_HANDOVER',
      evidenceFileId: await upload(financeA, 'REFUND_EVIDENCE'),
    }).expect(201);
    const disbursementId = recorded.body.data.id as string;
    const confirmIt = () =>
      post(financeB, `/admin/refund-disbursements/${disbursementId}/confirm`, {
        expectedVersion: 0,
      });
    const state = async () => ({
      claim: (await get(financeA, `/admin/claims/${claimId}`).expect(200)).body.data as Staff,
      refund: await prisma.refund.findUniqueOrThrow({ where: { id: decided.refundId! } }),
      disbursement: await prisma.refundDisbursement.findUniqueOrThrow({
        where: { id: disbursementId },
      }),
      books: await balances(t.marketId),
      drawer: await balance('platform_cash', t.marketId),
    });
    const before = await state();

    expect(code(await confirmIt())).toEqual([422, 'OFFICE_CASH_INSUFFICIENT']);
    expect(await state()).toEqual(before);
    expect([before.claim.status, before.claim.refundState, before.disbursement.status]).toEqual([
      'DECIDED',
      'WAITING',
      'RECORDED',
    ]);

    // Money comes back to the office: the same record can be confirmed.
    const back = await officeRecord({
      type: 'COMPANY_TRANSFER',
      marketId: t.marketId,
      amountMinor: UNIT.toString(),
      direction: 'IN',
      moneyPlace: 'OFFICE',
      bankReference: 'BOOKS-1',
      evidenceFileId: await upload(financeA, 'OFFICE_CASH_EVIDENCE'),
    });
    await post(financeB, `/admin/office-cash/records/${back.body.data.id}/confirm`, {
      expectedVersion: 1,
    }).expect(200);
    await confirmIt().expect(200);
    const after = await state();
    expect([after.claim.refundState, after.refund.status]).toEqual(['PAID', 'SUCCEEDED']);
    expect([after.books.owed, after.drawer]).toEqual([0n, 0n]);
  });

  it('an approved, unpaid claim is owed money and lowers the company transfer limit', async () => {
    const t = await delivered();
    await useOfficeCash(t.marketId);
    const claimId = await opened(t);
    await answerBoth(t, claimId);
    const before = (await officeOverview(t.marketId)).transferLimit;
    await decide(t, claimId, 'PLATFORM_AT_FAULT');
    const after = (await officeOverview(t.marketId)).transferLimit;
    const moved = (field: string) => BigInt(after[field]) - BigInt(before[field]);
    // refunds_payable is owed; expense_customer_refunds comes off the earnings.
    expect([moved('moneyMinor'), moved('owedMinor'), moved('resultMinor')]).toEqual([
      0n,
      UNIT,
      -UNIT,
    ]);
    const free = BigInt(after.moneyMinor) - BigInt(after.owedMinor);
    const earned = BigInt(after.resultMinor);
    const expected = free < earned ? free : earned;
    expect(after.limitMinor).toBe((expected > 0n ? expected : 0n).toString());
    expect(BigInt(after.limitMinor)).toBeLessThanOrEqual(BigInt(before.limitMinor));
  });

  it('a decision the posting gate refuses leaves the claim proposed, and it can be approved later', async () => {
    for (const result of ['STORE_AT_FAULT', 'PLATFORM_AT_FAULT']) {
      const t = await delivered();
      const claimId = await opened(t);
      await answerBoth(t, claimId);
      const proposalId = openProposal((await propose(financeA, claimId, result).expect(201)).body);
      const state = async () => ({
        claim: (await prisma.itemClaim.findUniqueOrThrow({ where: { id: claimId } })).status,
        refunds: await prisma.refund.count({ where: { orderId: t.orderId } }),
        postings: await prisma.ledgerTransaction.count({
          where: { marketId: t.marketId, kind: 'refund.liability' },
        }),
      });
      const before = await state();
      expect(before).toEqual({ claim: 'PROPOSED', refunds: 0, postings: 0 });
      const idem = key();
      const path = `/admin/claim-proposals/${proposalId}/approve`;
      inProduction = true;
      try {
        expect(code(await post(financeB, path, {}, idem))).toEqual([
          422,
          'POSTING_RULE_NOT_APPROVED',
        ]);
      } finally {
        inProduction = false;
      }
      expect(await state()).toEqual(before);
      await post(financeB, path, {}, idem).expect(200);
      expect(await state()).toEqual({ claim: 'DECIDED', refunds: 1, postings: 1 });
    }
  });

  it('is refused in production until the rules are confirmed', () => {
    const env = app.get<AppEnv>(APP_ENV);
    expect(env.ITEM_CLAIM_REFUNDS_PRODUCTION_ENABLED).toBe(false);
    expect(() => assertClaimRefundsEnabled({ ...env, NODE_ENV: 'production' })).toThrow(
      expect.objectContaining({ code: 'CLAIM_REFUNDS_DISABLED' }),
    );
    expect(() => assertClaimRefundsEnabled(env)).not.toThrow();
  });
});
