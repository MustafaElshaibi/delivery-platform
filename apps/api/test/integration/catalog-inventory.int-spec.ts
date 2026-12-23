import type { INestApplication } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { DomainError } from '../../src/common/errors/domain-error.js';
import { InventoryService } from '../../src/modules/inventory/inventory.public.js';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { offerStoreTypes } from '../helpers/store-types.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { newRegion } from '../helpers/hierarchy.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

const PASSWORD = 'merchant long passphrase';
const rand = () => randomInt(0, 1e9);
type Auth = { Authorization: string };

/**
 * T-CATALOG-001/002, T-INVENTORY-001/002 (D-010): branch catalog through the merchant portal,
 * tracked stock, and reservation primitives under concurrency, against real PostgreSQL.
 */
describe('Catalog and inventory (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let inventory: InventoryService;
  let ops: Auth;
  let cityId: string;
  let marketId: string;
  const http = () => request(app.getHttpServer());

  async function staffSession(): Promise<Auth> {
    const email = `ops-${rand()}@example.test`;
    await prisma.user.create({
      data: {
        email,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: 'Ops',
        roles: { create: [{ role: 'OPS_ADMIN' }] },
      },
    });
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(auth).expect(200);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
    await http()
      .post('/api/v1/me/mfa/totp/activate')
      .set(auth)
      .send({ code: totp.generate() })
      .expect(200);
    return auth;
  }

  async function member(
    merchantId: string,
    body: Record<string, unknown>,
    inviter: Auth,
    path: string,
  ): Promise<Auth> {
    const email = `m-${rand()}@example.test`;
    const inv = await http()
      .post(path)
      .set(inviter)
      .send({ email, ...body })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: inv.body.data.token, password: PASSWORD, displayName: 'Member' })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    void merchantId;
    return await secondFactor(app, email, login.body.data);
  }

  /** Active merchant with a restaurant (availability-only) and a grocery (tracked) branch. */
  async function setup() {
    const m = await http()
      .post('/api/v1/admin/merchants')
      .set(ops)
      .send({ name: `Shop ${rand()}`, marketId })
      .expect(201);
    const merchantId = m.body.data.id as string;
    const branch = async (kind: string) =>
      (
        await http()
          .post(`/api/v1/admin/merchants/${merchantId}/stores`)
          .set(ops)
          .send({
            name: `${kind} ${rand()}`,
            kind,
            cityId,
            addressText: 'Crater, Queen Arwa Street',
            location: { lat: 12.78, lng: 45.03 },
            deliveryMode: 'PLATFORM_ONLY',
            prepTimeMinutes: 15,
          })
          .expect(201)
      ).body.data.id as string;
    const restaurant = await branch('RESTAURANT');
    const grocery = await branch('GROCERY');
    await http()
      .post(`/api/v1/admin/merchants/${merchantId}/status`)
      .set(ops)
      .send({ status: 'ACTIVE', reason: 'approved' })
      .expect(200);
    const owner = await member(
      merchantId,
      { role: 'OWNER' },
      ops,
      `/api/v1/admin/merchants/${merchantId}/invitations`,
    );
    return { merchantId, restaurant, grocery, owner };
  }

  const category = async (auth: Auth, storeId: string, name = `Cat ${rand()}`) =>
    (
      await http()
        .post(`/api/v1/merchant/stores/${storeId}/categories`)
        .set(auth)
        .send({ name })
        .expect(201)
    ).body.data.id as string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    inventory = app.get(InventoryService);
    await prisma.$queryRaw`SELECT 1`;
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    ops = await staffSession();
    marketId = (
      await http()
        .post('/api/v1/admin/geo/markets')
        .set(ops)
        .send({
          code: `ci-${rand()}`,
          name: 'Catalog test',
          currencyCode: 'YER',
          countryCode: 'YE',
          cashRoundingMinor: '100',
        })
        .expect(201)
    ).body.data.id as string;
    await offerStoreTypes(app, ops, marketId);
    cityId = (
      await http()
        .post('/api/v1/admin/geo/cities')
        .set(ops)
        .send({
          code: `cc-${rand()}`,
          nameAr: 'عدن',
          nameEn: 'Aden',
          timezone: 'Asia/Aden',
          marketId,
          regionId: await newRegion(http, ops),
        })
        .expect(201)
    ).body.data.id as string;
  });

  afterAll(async () => {
    await app.close();
  });

  it('builds a restaurant catalog with variants and option rules; prices are minor-unit strings', async () => {
    const { restaurant, owner } = await setup();
    const categoryId = await category(owner, restaurant, 'Sandwiches');
    const dup = await http()
      .post(`/api/v1/merchant/stores/${restaurant}/categories`)
      .set(owner)
      .send({ name: 'Sandwiches' })
      .expect(409);
    expect(dup.body.error.code).toBe('CATEGORY_NAME_TAKEN');

    const created = await http()
      .post(`/api/v1/merchant/stores/${restaurant}/products`)
      .set(owner)
      .send({
        categoryId,
        name: 'Shawarma',
        nameAr: 'شاورما',
        priceMinor: '120000',
        variants: [
          { name: 'Regular', priceMinor: '120000' },
          { name: 'Large', priceMinor: '150000' },
        ],
        optionGroups: [
          {
            name: 'Extras',
            minSelect: 0,
            maxSelect: 2,
            options: [{ name: 'Cheese', priceMinor: '20000' }, { name: 'Garlic' }],
          },
        ],
      })
      .expect(201);
    expect(created.body.data).toMatchObject({
      name: 'Shawarma',
      priceMinor: '120000',
      isAvailable: true,
    });
    expect(created.body.data.variants.map((v: { priceMinor: string }) => v.priceMinor)).toEqual([
      '120000',
      '150000',
    ]); // entry order
    expect(created.body.data.optionGroups[0].options[1]).toMatchObject({
      name: 'Garlic',
      priceMinor: '0',
    });

    // Availability-only branches never get stock rows (no invented quantities, D-010).
    expect(await prisma.inventoryItem.count({ where: { storeId: restaurant } })).toBe(0);

    for (const [body, code] of [
      [{ priceMinor: '1000000000000001' }, 'INVALID_PRICE'],
      [
        { optionGroups: [{ name: 'X', minSelect: 3, maxSelect: 2, options: [{ name: 'a' }] }] },
        'INVALID_OPTION_RULES',
      ],
      [
        { optionGroups: [{ name: 'X', minSelect: 2, maxSelect: 2, options: [{ name: 'a' }] }] },
        'INVALID_OPTION_RULES',
      ],
      [
        {
          variants: [
            { name: 'A', priceMinor: '1' },
            { name: 'a', priceMinor: '2' },
          ],
        },
        'VALIDATION_FAILED',
      ],
    ] as const) {
      const res = await http()
        .post(`/api/v1/merchant/stores/${restaurant}/products`)
        .set(owner)
        .send({ categoryId, name: `P ${rand()}`, priceMinor: '1000', ...body })
        .expect(400);
      expect(res.body.error.code).toBe(code);
    }
    await http()
      .post(`/api/v1/merchant/stores/${restaurant}/products`)
      .set(owner)
      .send({ categoryId, name: 'Negative', priceMinor: '-5' })
      .expect(400);

    // Edit the price, then soft-delete: the product leaves the catalog but its row remains.
    const productId = created.body.data.id as string;
    const edited = await http()
      .patch(`/api/v1/merchant/stores/${restaurant}/products/${productId}`)
      .set(owner)
      .send({ priceMinor: '125000' })
      .expect(200);
    expect(edited.body.data.priceMinor).toBe('125000');
    await http()
      .delete(`/api/v1/merchant/stores/${restaurant}/products/${productId}`)
      .set(owner)
      .expect(200);
    const view = await http()
      .get(`/api/v1/merchant/stores/${restaurant}/catalog`)
      .set(owner)
      .expect(200);
    expect(view.body.data[0].products).toHaveLength(0);
    expect(await prisma.product.count({ where: { id: productId } })).toBe(1);
    await http()
      .patch(`/api/v1/merchant/stores/${restaurant}/products/${productId}`)
      .set(owner)
      .send({ name: 'Back' })
      .expect(404);
  });

  it('isolates merchants and branches; staff can mark items sold out but not edit the catalog', async () => {
    const a = await setup();
    const b = await setup();
    const categoryId = await category(a.owner, a.restaurant);
    const product = (
      await http()
        .post(`/api/v1/merchant/stores/${a.restaurant}/products`)
        .set(a.owner)
        .send({ categoryId, name: 'Falafel', priceMinor: '50000' })
        .expect(201)
    ).body.data.id as string;

    await http().get(`/api/v1/merchant/stores/${a.restaurant}/catalog`).set(b.owner).expect(404);
    await http()
      .post(`/api/v1/merchant/stores/${a.restaurant}/products`)
      .set(b.owner)
      .send({ categoryId, name: 'Intruder', priceMinor: '1' })
      .expect(404);
    // A category from another branch (even of the same merchant) is refused.
    const wrong = await http()
      .post(`/api/v1/merchant/stores/${a.grocery}/products`)
      .set(a.owner)
      .send({ categoryId, name: 'Misplaced', priceMinor: '1' })
      .expect(404);
    expect(wrong.body.error.code).toBe('CATEGORY_NOT_FOUND');
    await expect(
      prisma.$executeRaw`INSERT INTO products (id, store_id, category_id, name, price_minor, updated_at)
        VALUES (gen_random_uuid(), ${a.grocery}::uuid, ${categoryId}::uuid, 'Raw misplaced', 1, now())`,
    ).rejects.toThrow(/products_category_id_store_id_fkey|foreign key/i);

    const staff = await member(
      a.merchantId,
      { role: 'STAFF', storeIds: [a.restaurant] },
      a.owner,
      `/api/v1/merchant/merchants/${a.merchantId}/invitations`,
    );
    const soldOut = await http()
      .put(`/api/v1/merchant/stores/${a.restaurant}/products/${product}/availability`)
      .set(staff)
      .send({ available: false })
      .expect(200);
    expect(soldOut.body.data.isAvailable).toBe(false);
    await http()
      .patch(`/api/v1/merchant/stores/${a.restaurant}/products/${product}`)
      .set(staff)
      .send({ priceMinor: '1' })
      .expect(403);
    await http().get(`/api/v1/merchant/stores/${a.grocery}/catalog`).set(staff).expect(404);
  });

  it('tracked branches get one stock row per sellable unit; counts need a reason and respect reservations', async () => {
    const { grocery, owner } = await setup();
    const categoryId = await category(owner, grocery);
    const rice = (
      await http()
        .post(`/api/v1/merchant/stores/${grocery}/products`)
        .set(owner)
        .send({ categoryId, name: 'Rice 1 kg', priceMinor: '90000' })
        .expect(201)
    ).body.data.id as string;
    await http()
      .post(`/api/v1/merchant/stores/${grocery}/products`)
      .set(owner)
      .send({
        categoryId,
        name: 'Water',
        priceMinor: '10000',
        variants: [
          { name: '500 ml', priceMinor: '10000' },
          { name: '1.5 l', priceMinor: '20000' },
        ],
      })
      .expect(201);
    const stock = await http()
      .get(`/api/v1/merchant/stores/${grocery}/inventory`)
      .set(owner)
      .expect(200);
    expect(stock.body.data).toHaveLength(3);
    const riceItem = (stock.body.data as { itemId: string; productId: string }[]).find(
      (s) => s.productId === rice,
    )!;

    const counted = await http()
      .post(`/api/v1/merchant/stores/${grocery}/inventory/${riceItem.itemId}/adjust`)
      .set(owner)
      .send({ onHand: 10, reason: 'Opening count' })
      .expect(201);
    expect(counted.body.data).toMatchObject({ onHand: 10, reserved: 0, available: 10 });
    const movement = await prisma.inventoryMovement.findFirstOrThrow({
      where: { itemId: riceItem.itemId },
    });
    expect(movement).toMatchObject({
      type: 'ADJUSTMENT',
      onHandDelta: 10,
      reason: 'Opening count',
    });

    await prisma.$transaction((tx) =>
      inventory.reserve(tx, {
        orderId: randomUUID(),
        lines: [{ itemId: riceItem.itemId, quantity: 4 }],
        expiresAt: null,
      }),
    );
    const below = await http()
      .post(`/api/v1/merchant/stores/${grocery}/inventory/${riceItem.itemId}/adjust`)
      .set(owner)
      .send({ onHand: 3, reason: 'Recount' })
      .expect(422);
    expect(below.body.error.code).toBe('STOCK_BELOW_RESERVED');
  });

  it('reservations: exactly one of many concurrent orders gets the last unit; commit, release and write-off', async () => {
    const { grocery, owner } = await setup();
    const categoryId = await category(owner, grocery);
    await http()
      .post(`/api/v1/merchant/stores/${grocery}/products`)
      .set(owner)
      .send({ categoryId, name: 'Milk', priceMinor: '30000' })
      .expect(201);
    const [item] = (
      await http().get(`/api/v1/merchant/stores/${grocery}/inventory`).set(owner).expect(200)
    ).body.data as {
      itemId: string;
    }[];
    const itemId = item!.itemId;
    await inventory.adjust(itemId, {
      onHand: 1,
      reason: 'Last unit',
      actorId: randomUUID(),
      storeId: grocery,
    });

    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        prisma.$transaction((tx) =>
          inventory.reserve(tx, {
            orderId: randomUUID(),
            lines: [{ itemId, quantity: 1 }],
            expiresAt: null,
          }),
        ),
      ),
    );
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    for (const a of attempts.filter((x) => x.status === 'rejected')) {
      expect(((a as PromiseRejectedResult).reason as DomainError).code).toBe('INSUFFICIENT_STOCK');
    }
    let row = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
    expect([row.onHand, row.reserved]).toEqual([1, 1]);

    // Release returns the unit; a second release of the same order is a no-op.
    const winner = await prisma.inventoryReservation.findFirstOrThrow({
      where: { itemId, status: 'ACTIVE' },
    });
    expect(
      await prisma.$transaction((tx) => inventory.release(tx, winner.orderId, 'cancelled')),
    ).toBe(1);
    expect(
      await prisma.$transaction((tx) => inventory.release(tx, winner.orderId, 'cancelled')),
    ).toBe(0);
    row = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
    expect([row.onHand, row.reserved]).toEqual([1, 0]);

    // Reserve with a payment deadline, clear it on payment, commit at pickup.
    await inventory.adjust(itemId, {
      onHand: 10,
      reason: 'Delivery received',
      actorId: randomUUID(),
      storeId: grocery,
    });
    const paid = randomUUID();
    await prisma.$transaction((tx) =>
      inventory.reserve(tx, {
        orderId: paid,
        lines: [
          { itemId, quantity: 2 },
          { itemId, quantity: 1 },
        ],
        expiresAt: new Date(Date.now() + 600_000),
      }),
    );
    await prisma.$transaction((tx) => inventory.clearDeadline(tx, paid));
    expect(
      (await prisma.inventoryReservation.findFirstOrThrow({ where: { orderId: paid } })).expiresAt,
    ).toBeNull();
    await prisma.$transaction((tx) =>
      inventory.releasePartial(tx, { orderId: paid, itemId, quantity: 1, reason: 'Item damaged' }),
    );
    expect(await prisma.$transaction((tx) => inventory.commit(tx, paid))).toBe(1);
    row = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
    expect([row.onHand, row.reserved]).toEqual([8, 0]);

    const spoiled = randomUUID();
    await prisma.$transaction((tx) =>
      inventory.reserve(tx, {
        orderId: spoiled,
        lines: [{ itemId, quantity: 2 }],
        expiresAt: null,
      }),
    );
    await prisma.$transaction((tx) => inventory.writeOff(tx, spoiled, 'Prepared, then cancelled'));
    row = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
    expect([row.onHand, row.reserved]).toEqual([6, 0]);

    const types = (
      await prisma.inventoryMovement.findMany({ where: { itemId }, orderBy: { createdAt: 'asc' } })
    ).map((m) => m.type);
    expect(types).toEqual(
      expect.arrayContaining([
        'RESERVE',
        'RELEASE',
        'RELEASE_PARTIAL',
        'SALE',
        'WRITE_OFF',
        'ADJUSTMENT',
      ]),
    );

    // Database guarantees with the application bypassed.
    await expect(
      prisma.$executeRaw`UPDATE inventory_items SET reserved = on_hand + 1 WHERE id = ${itemId}::uuid`,
    ).rejects.toThrow(/inventory_items_quantities_check/);
    await expect(
      prisma.$executeRaw`UPDATE inventory_movements SET on_hand_delta = 0 WHERE item_id = ${itemId}::uuid`,
    ).rejects.toThrow(/permission denied/);
    await expect(
      prisma.$executeRaw`DELETE FROM inventory_movements WHERE item_id = ${itemId}::uuid`,
    ).rejects.toThrow(/permission denied/);
  });

  it('switching inventory mode keeps stock consistent; category renames cannot collide', async () => {
    const { restaurant, owner } = await setup();
    const categoryId = await category(owner, restaurant, 'Mains');
    await category(owner, restaurant, 'Drinks');
    const renamed = await http()
      .patch(`/api/v1/merchant/stores/${restaurant}/categories/${categoryId}`)
      .set(owner)
      .send({ name: 'Drinks' })
      .expect(409);
    expect(renamed.body.error.code).toBe('CATEGORY_NAME_TAKEN');

    const product = (
      await http()
        .post(`/api/v1/merchant/stores/${restaurant}/products`)
        .set(owner)
        .send({
          categoryId,
          name: 'Kabsa',
          priceMinor: '200000',
          variants: [
            { name: 'Half', priceMinor: '120000' },
            { name: 'Full', priceMinor: '200000' },
          ],
        })
        .expect(201)
    ).body.data.id as string;
    expect(await prisma.inventoryItem.count({ where: { productId: product } })).toBe(0);

    // To TRACKED: every existing sellable unit (here: two variants) gets a stock row.
    const tracked = await http()
      .patch(`/api/v1/admin/stores/${restaurant}/inventory-mode`)
      .set(ops)
      .send({ inventoryMode: 'TRACKED' })
      .expect(200);
    expect(tracked.body.data.inventoryMode).toBe('TRACKED');
    const items = await prisma.inventoryItem.findMany({ where: { productId: product } });
    expect(items).toHaveLength(2);

    // Away from TRACKED is refused while stock is reserved for an open order.
    await inventory.adjust(items[0]!.id, {
      onHand: 5,
      reason: 'First count',
      actorId: randomUUID(),
      storeId: restaurant,
    });
    const orderId = randomUUID();
    await prisma.$transaction((tx) =>
      inventory.reserve(tx, {
        orderId,
        lines: [{ itemId: items[0]!.id, quantity: 1 }],
        expiresAt: null,
      }),
    );
    const locked = await http()
      .patch(`/api/v1/admin/stores/${restaurant}/inventory-mode`)
      .set(ops)
      .send({ inventoryMode: 'AVAILABILITY_ONLY' })
      .expect(409);
    expect(locked.body.error.code).toBe('INVENTORY_MODE_LOCKED');
    await prisma.$transaction((tx) => inventory.release(tx, orderId, 'cancelled'));
    await http()
      .patch(`/api/v1/admin/stores/${restaurant}/inventory-mode`)
      .set(ops)
      .send({ inventoryMode: 'AVAILABILITY_ONLY' })
      .expect(200);
    // The general admin settings route no longer accepts the inventory mode.
    await http()
      .patch(`/api/v1/admin/stores/${restaurant}/admin-settings`)
      .set(ops)
      .send({ inventoryMode: 'TRACKED' })
      .expect(400);
  });
});
