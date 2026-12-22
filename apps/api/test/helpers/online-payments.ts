import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { PAYMENT_PROVIDER } from '../../src/modules/payments/application/payment-provider.token.js';
import { FakeSandboxPaymentAdapter } from '../../src/modules/payments/infrastructure/fake-sandbox-payment.adapter.js';
import { type Auth, CRATER, marketplace } from './marketplace.js';
import { ordering } from './ordering.js';

/** The settings an online-payment suite needs, in one call (test fixtures only). */
export async function onlineWorld(app: INestApplication, options: { currency?: string } = {}) {
  const prisma = app.get(PrismaService);
  const fake = app.get<FakeSandboxPaymentAdapter>(PAYMENT_PROVIDER);
  const world = marketplace(app);
  const order = ordering(world);
  const http = () => world.http();
  const ops = await world.staff('OPS_ADMIN');
  const finance = await world.staff('FINANCE');
  const superAdmin = await world.superAdmin();
  const { geo, shop, productId } = await order.pricedShop(ops, options.currency);

  /** Card payment on, a payment window and an enabled fake route for this market. */
  async function enableOnline(
    options: { card?: boolean; window?: boolean; route?: boolean; grace?: number } = {},
  ) {
    if (options.card !== false) {
      await order.setPolicy(superAdmin, 'payment.methods', 'MARKET', geo.marketId, {
        cashOnDelivery: true,
        card: true,
      });
    }
    if (options.window !== false) {
      await order.setPolicy(finance, 'payments.online_collection', 'MARKET', geo.marketId, {
        mode: 'CAPTURE_AT_CHECKOUT',
        paymentWindowSeconds: 900,
        expiryGraceSeconds: options.grace ?? 60,
        maxAttemptsPerPayment: 3,
      });
    }
    if (options.route !== false) {
      const config = await prisma.paymentProviderConfig.upsert({
        where: { providerKey_mode: { providerKey: 'fake-sandbox', mode: 'SANDBOX' } },
        update: { enabled: true },
        create: { providerKey: 'fake-sandbox', mode: 'SANDBOX', enabled: true },
      });
      await prisma.paymentProviderRoute.deleteMany({ where: { method: 'CARD' } });
      await prisma.paymentProviderRoute.create({
        data: { providerId: config.id, method: 'CARD', priority: 0 },
      });
    }
  }

  async function address(c: { auth: Auth }) {
    return (
      await http()
        .post('/api/v1/me/addresses')
        .set(c.auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market, blue door',
          location: CRATER,
          marketId: geo.marketId,
        })
        .expect(201)
    ).body.data.id as string;
  }

  /** A new customer's cart, address and ONLINE quote (the raw supertest response). */
  async function quoteOnline(
    customer?: Awaited<ReturnType<typeof world.customer>>,
    cart: { quantity?: number; store?: { storeId: string; productId: string } } = {},
  ) {
    const c = customer ?? (await world.customer());
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({
        storeId: cart.store?.storeId ?? shop.storeId,
        productId: cart.store?.productId ?? productId,
        quantity: cart.quantity ?? 1,
        replaceCart: true,
      })
      .expect(201);
    const addressId = await address(c);
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'ONLINE' });
    return { c, addressId, quote };
  }

  /** Places an ONLINE order (AWAITING_PAYMENT). */
  async function placeOnline(
    customer?: Awaited<ReturnType<typeof world.customer>>,
    cart: {
      quantity?: number;
      missingItemsPolicy?: string;
      store?: { storeId: string; productId: string };
    } = {},
  ) {
    const { c, addressId, quote } = await quoteOnline(customer, cart);
    const res = await http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({
        quoteId: quote.body.data.quoteId,
        addressId,
        paymentMethod: 'ONLINE',
        ...(cart.missingItemsPolicy ? { missingItemsPolicy: cart.missingItemsPolicy } : {}),
      })
      .expect(201);
    return { customer: c, orderId: res.body.data.id as string, order: res.body.data };
  }

  const checkout = (c: { auth: Auth }, orderId: string, key = `k-${randomUUID()}`) =>
    http()
      .post(`/api/v1/orders/${orderId}/payment/checkout-session`)
      .set(c.auth)
      .set('Idempotency-Key', key);

  /** Owner-role connection for steps the runtime role must never do (clock shifts). */
  async function withOwner<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  /** Moves an online order's payment window `seconds` into the past (orders, payment, stock). */
  async function ageWindow(orderId: string, seconds: number) {
    await withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      const shift = `make_interval(secs => ${Number(seconds)})`;
      await db.query(
        `UPDATE orders SET payment_deadline = payment_deadline - ${shift} WHERE id = $1`,
        [orderId],
      );
      await db.query(
        `UPDATE payments SET payment_deadline = payment_deadline - ${shift} WHERE order_id = $1 AND method = 'ONLINE'`,
        [orderId],
      );
      await db.query(
        `UPDATE inventory_reservations SET expires_at = expires_at - ${shift} WHERE order_id = $1 AND expires_at IS NOT NULL`,
        [orderId],
      );
      await db.query('COMMIT');
    });
  }

  async function cleanup() {
    await prisma.paymentProviderRoute.deleteMany({ where: { method: 'CARD' } });
  }

  return {
    app,
    prisma,
    fake,
    world,
    order,
    http,
    ops,
    finance,
    superAdmin,
    geo,
    shop,
    productId,
    enableOnline,
    address,
    quoteOnline,
    placeOnline,
    checkout,
    ageWindow,
    withOwner,
    cleanup,
  };
}

export type OnlineWorld = Awaited<ReturnType<typeof onlineWorld>>;
