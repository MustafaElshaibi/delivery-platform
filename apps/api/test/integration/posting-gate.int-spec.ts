import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { AppModule } from '../../src/app.module.js';
import { encryptSecret } from '../../src/common/security/secret-box.js';
import { parseEnv } from '../../src/config/env.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { productionPostingGate } from '../../src/modules/ledger/application/production-posting-gate.js';
import {
  POSTING_RULE_GATE,
  type PostingRuleGate,
} from '../../src/modules/ledger/application/posting.service.js';
import { PostingRulesReadiness } from '../../src/modules/ledger/application/posting-rules-readiness.js';
import { PolicyResolver } from '../../src/modules/configuration/configuration.public.js';
import { MarketReadiness } from '../../src/modules/geo/geo.public.js';
import { WebhookApplyService } from '../../src/modules/payments/application/webhook-apply.service.js';
import { signWebhookPayload } from '../../src/modules/payments/infrastructure/webhook-signing.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import { type Auth, CRATER } from '../helpers/marketplace.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/**
 * T-SETTLEMENT-002, D-055: the running system with the production gate and no rule approved. A
 * signed provider event still records the money; completion is refused whole and works once the
 * rules are approved. Only the gate is put in production mode (the unit test covers the binding).
 */
describe('Production posting gate (real API + PostgreSQL, fake sandbox provider)', () => {
  const SECRET = 'whsec_gate_secret_value';
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const production = productionPostingGate('production');
  let approved = false;
  const gate: PostingRuleGate = {
    allows: (rule, marketId) => approved || production.allows(rule, marketId),
  };
  let app: INestApplication;
  let w: OnlineWorld;
  let configId: string;
  const key = () => `k-${randomUUID()}`;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    process.env.COMMUNICATION_CREDENTIALS_KEY = randomBytes(32).toString('base64');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(POSTING_RULE_GATE)
      .useValue(gate)
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
    w = await onlineWorld(app);
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
    const config = await w.prisma.paymentProviderConfig.update({
      where: { providerKey_mode: { providerKey: 'fake-sandbox', mode: 'SANDBOX' } },
      data: {
        encryptedCredentials: encryptSecret(
          {
            purpose: 'communication-credentials',
            current: process.env.COMMUNICATION_CREDENTIALS_KEY,
            previous: [],
          },
          JSON.stringify({ webhookSigningSecret: SECRET }),
        ),
      },
    });
    configId = config.id;
  }, 120_000);

  beforeEach(() => {
    approved = false;
  });

  afterAll(async () => {
    await w.prisma.paymentProviderConfig.updateMany({ data: { encryptedCredentials: null } });
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
    delete process.env.COMMUNICATION_CREDENTIALS_KEY;
  });

  const attemptOf = (orderId: string) =>
    w.prisma.paymentAttempt.findFirstOrThrow({ where: { payment: { orderId } } });
  const orderOf = (orderId: string) => w.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const kindsOf = async (orderId: string) =>
    (
      await w.prisma.ledgerTransaction.findMany({
        where: { metadata: { path: ['orderId'], equals: orderId } },
      })
    )
      .map((t) => t.kind)
      .sort();

  /** The provider's signed capture event, delivered to the webhook endpoint and processed. */
  async function webhookCapture(orderId: string, amountOver = 0n) {
    const attempt = await attemptOf(orderId);
    const eventId = `evt_${randomUUID()}`;
    const raw = JSON.stringify({
      id: eventId,
      type: 'payment.captured',
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      data: {
        attempt_id: attempt.id,
        payment_id: attempt.paymentId,
        order_id: attempt.orderId,
        market_id: attempt.marketId,
        payment_ref: `pi_${randomUUID()}`,
        amount_minor: (attempt.amountMinor + amountOver).toString(),
        currency: attempt.currency,
      },
    });
    await w
      .http()
      .post(`/api/v1/payments/webhooks/fake-sandbox/${configId}`)
      .set('content-type', 'application/json')
      .set('x-fake-signature', signWebhookPayload(SECRET, Math.floor(Date.now() / 1000), raw))
      .send(raw)
      .expect(200);
    const event = await w.prisma.paymentWebhookEvent.findFirstOrThrow({
      where: { providerEventId: eventId },
    });
    await w.prisma.$transaction((tx) => app.get(WebhookApplyService).process(tx, event.id));
    return attempt.id;
  }

  /** Placed while the rules were approved: checkout offers nothing online otherwise (D-055). */
  async function placedOnline() {
    approved = true;
    const placed = await w.placeOnline();
    approved = false;
    await w.checkout(placed.customer, placed.orderId).expect(200);
    return placed;
  }

  async function paidOrder() {
    const placed = await placedOnline();
    await webhookCapture(placed.orderId);
    return placed;
  }

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}, k = key()) =>
    w
      .http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', k)
      .send(body);

  /** Accepted, prepared and on the way with a platform courier; `body` delivers a paid order. */
  async function departed(
    orderId: string,
    customer: { auth: Auth },
    atStore?: (deliveryId: string) => Promise<unknown>,
  ) {
    const courier = await w.world.courier(w.ops, w.geo.cityId, { online: true, location: near });
    await w.order.merchant(w.shop.owner, orderId, 'accept').expect(200);
    const delivery = await w.prisma.delivery.findFirstOrThrow({ where: { orderId } });
    await app.get(DispatchService).startDue(delivery.id);
    const offer = await w.prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING', courierId: courier.userId },
    });
    await w
      .http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await w.order.merchant(w.shop.owner, orderId, 'start-preparing').expect(200);
    await w.order.merchant(w.shop.owner, orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(courier.auth, delivery.id, step).expect(200);
      if (step === 'arrived') await atStore?.(delivery.id);
    }
    // A paid order is handed over with the customer's code (D-025).
    const code = await w
      .http()
      .post(`/api/v1/orders/${orderId}/delivery-pin`)
      .set(customer.auth)
      .send({});
    const body = {
      collectedMinor: '0',
      ...(code.body.data?.pin ? { pin: code.body.data.pin } : {}),
    };
    return { courier, deliveryId: delivery.id, body };
  }

  async function unbalanced() {
    const rows = await w.prisma.$queryRaw<{ difference: string }[]>`
      SELECT coalesce(sum(CASE e.direction WHEN 'DEBIT' THEN e.amount_minor ELSE -e.amount_minor END), 0)::text
             AS difference
        FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
       WHERE a.market_id = ${w.geo.marketId}::uuid`;
    return rows[0]!.difference;
  }

  it('records a webhook capture, matched or not, with no rule approved', async () => {
    const placed = await paidOrder();
    expect((await orderOf(placed.orderId)).status).toBe('PLACED');
    expect(await kindsOf(placed.orderId)).toEqual(['online.captured']);

    const wrong = await placedOnline();
    const attemptId = await webhookCapture(wrong.orderId, 100n);
    expect(
      await w.prisma.ledgerTransaction.count({
        where: { sourceId: attemptId, kind: 'online.unapplied_receipt' },
      }),
    ).toBe(1);
    expect(await w.prisma.refund.count({ where: { orderId: wrong.orderId } })).toBe(1);
    expect(await unbalanced()).toBe('0');
  });

  it('cancels a paid order and books what is owed back', async () => {
    const placed = await paidOrder();
    await w
      .http()
      .post(`/api/v1/orders/${placed.orderId}/cancel`)
      .set(placed.customer.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    expect(await kindsOf(placed.orderId)).toEqual(['online.captured', 'refund.liability']);
    expect(await unbalanced()).toBe('0');
  });

  it('refuses completion whole, and the same request succeeds after approval', async () => {
    const placed = await paidOrder();
    const t = await departed(placed.orderId, placed.customer);
    const k = key();
    const refused = await act(t.courier.auth, t.deliveryId, 'delivered', t.body, k);
    expect([refused.status, refused.body.error.code]).toEqual([422, 'POSTING_RULE_NOT_APPROVED']);
    // Nothing half-applied: not completed, still on the way, no accrual and no completion entry.
    expect((await orderOf(placed.orderId)).status).not.toBe('COMPLETED');
    const delivery = () => w.prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    const before = await delivery();
    expect(before.status).toBe('EN_ROUTE');
    expect(await kindsOf(placed.orderId)).toEqual(['online.captured']);
    const assignment = await w.prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'ACTIVE' },
    });
    expect(await w.prisma.ledgerTransaction.count({ where: { sourceId: assignment.id } })).toBe(0);

    approved = true;
    await act(t.courier.auth, t.deliveryId, 'delivered', t.body, k).expect(200);
    expect((await orderOf(placed.orderId)).status).toBe('COMPLETED');
    expect((await delivery()).status).toBe('DELIVERED');
    expect(await kindsOf(placed.orderId)).toEqual(['online.captured', 'online.order_completed']);
    expect(await w.prisma.ledgerTransaction.count({ where: { sourceId: assignment.id } })).toBe(1);

    // A replay after the rules lose their approval is not refused: the entry is already there.
    approved = false;
    await act(t.courier.auth, t.deliveryId, 'delivered', t.body, k).expect(200);
    expect(await unbalanced()).toBe('0');
  });

  it('concurrent completions while refused change nothing', async () => {
    const placed = await paidOrder();
    const t = await departed(placed.orderId, placed.customer);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => act(t.courier.auth, t.deliveryId, 'delivered', t.body)),
    );
    for (const res of results) expect(res.status).toBe(422);
    expect(await kindsOf(placed.orderId)).toEqual(['online.captured']);
  });

  it('completes a cash order: the courier already holds the cash', async () => {
    await w.order.setPolicy(w.superAdmin, 'payment.methods', 'MARKET', w.geo.marketId, {
      cashOnDelivery: true,
      card: true,
    });
    const placed = await w.order.placeOrder(w.shop, w.productId);
    const t = await departed(placed.orderId, placed.customer);
    const d = await w.prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    await act(t.courier.auth, t.deliveryId, 'delivered', {
      ...t.body,
      collectedMinor: d.expectedCashMinor.toString(),
    }).expect(200);
    expect(await kindsOf(placed.orderId)).toContain('cash.delivery_collected');
    expect(await unbalanced()).toBe('0');
  });

  it('offers no online payment while the completion rule is unapproved', async () => {
    const refused = (await w.quoteOnline()).quote;
    expect([refused.status, refused.body.error.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);

    approved = true;
    const offered = await w.quoteOnline();
    expect([offered.quote.status, offered.quote.body.error]).toEqual([201, undefined]);
    // The rule loses its approval between the quote and the order: the order is refused too.
    approved = false;
    const order = await w
      .http()
      .post('/api/v1/orders')
      .set(offered.c.auth)
      .set('Idempotency-Key', key())
      .send({
        quoteId: offered.quote.body.data.quoteId,
        addressId: offered.addressId,
        paymentMethod: 'ONLINE',
      });
    expect([order.status, order.body.error.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
  });

  it('says online is available on a cash quote only while the completion rule is approved', async () => {
    const customer = await w.world.customer();
    approved = true;
    const { addressId } = await w.quoteOnline(customer);
    approved = false;
    const cashQuote = async () =>
      (
        await w
          .http()
          .post('/api/v1/checkout/quote')
          .set(customer.auth)
          .send({ addressId, paymentMethod: 'CASH' })
          .expect(201)
      ).body.data as { quoteId: string; onlineAvailable: boolean };
    const stored = async (quoteId: string) =>
      (await w.http().get(`/api/v1/checkout/quotes/${quoteId}`).set(customer.auth).expect(200)).body
        .data.onlineAvailable as boolean;

    const withheld = await cashQuote();
    expect([withheld.onlineAvailable, await stored(withheld.quoteId)]).toEqual([false, false]);
    approved = true;
    const offered = await cashQuote();
    expect([offered.onlineAvailable, await stored(offered.quoteId)]).toEqual([true, true]);
    // Read again after the approval is gone: what is shown is what would be accepted now.
    approved = false;
    expect(await stored(offered.quoteId)).toBe(false);
  });

  it('records a pickup with waiting pay: an accounting review never blocks it', async () => {
    await w
      .http()
      .post('/api/v1/admin/courier-addition-rules')
      .set(await w.world.staff('FINANCE'))
      .send({
        scope: 'MARKET',
        scopeId: w.geo.marketId,
        fixture: true,
        kind: 'WAITING_TIME',
        perMinuteMinor: '1000',
        graceMinutes: 10,
      })
      .expect(201);
    await w.order.setPolicy(w.superAdmin, 'payment.methods', 'MARKET', w.geo.marketId, {
      cashOnDelivery: true,
      card: true,
    });
    const placed = await w.order.placeOrder(w.shop, w.productId);
    // The history is append-only for the application role: move the arrival back as the owner.
    const waited = (deliveryId: string) =>
      w.withOwner(async (owner) => {
        const table = 'ALTER TABLE delivery_status_history';
        await owner.query('BEGIN');
        await owner.query(`${table} DISABLE TRIGGER delivery_status_history_immutable`);
        await owner.query(
          `UPDATE delivery_status_history SET created_at = now() - interval '25 minutes'
            WHERE delivery_id = $1::uuid AND to_status = 'AT_STORE'`,
          [deliveryId],
        );
        await owner.query(`${table} ENABLE TRIGGER delivery_status_history_immutable`);
        await owner.query('COMMIT');
      });
    const t = await departed(placed.orderId, placed.customer, waited);
    const addition = await w.prisma.courierPayAddition.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, kind: 'WAITING_TIME' },
    });
    expect(addition.amountMinor).toBe(15000n);
    expect(
      await w.prisma.ledgerTransaction.count({
        where: { sourceId: addition.id, ruleKey: 'courier.addition_accrued.cost' },
      }),
    ).toBe(1);
    expect(await unbalanced()).toBe('0');
  });

  it('activation readiness names the unapproved rules in production only', async () => {
    const readiness = (nodeEnv: 'production' | 'test') =>
      new PostingRulesReadiness(
        { register: () => undefined } as unknown as MarketReadiness,
        app.get(PolicyResolver),
        { ...parseEnv(process.env), NODE_ENV: nodeEnv },
      );
    expect(await readiness('test').check(w.geo.marketId, w.prisma)).toEqual([]);
    const [item, online] = await readiness('production').check(w.geo.marketId, w.prisma);
    expect(online).toMatchObject({ key: 'onlinePaymentRules', ok: false });
    expect(online!.message).toContain('online.order_completed.platform_courier');
    expect(item).toMatchObject({ key: 'postingRules', ok: false });
    expect(item!.message).toContain('online.captured');
    expect(item!.message).not.toContain('online.order_completed.merchant_courier');
  });
});
