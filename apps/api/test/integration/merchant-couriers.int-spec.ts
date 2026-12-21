import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, randomPhone } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-011 (D-014, D-022): nomination and approval of a merchant's own couriers, against
 * real PostgreSQL.
 */
describe('Merchant couriers: nomination and employment (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let mc: ReturnType<typeof merchantCouriers>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string };
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let secondStore: string;
  const http = () => world.http();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    mc = merchantCouriers(world);
    ops = await world.staff('OPS_ADMIN');
    const priced = await ordering(world).pricedShop(ops);
    geo = priced.geo;
    shop = priced.shop;
    secondStore = await mc.addBranch(ops, shop.merchantId, geo.cityId);
  });

  afterAll(async () => {
    await app.close();
  });

  const listMine = (auth: Auth) => http().get('/api/v1/courier/nominations').set(auth);

  async function asOwner(statements: string[]) {
    const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try {
      for (const sql of statements) await owner.query(sql);
    } finally {
      await owner.end();
    }
  }

  it('answers the same whether or not an account uses the number, and masks it', async () => {
    const known = await world.customer();
    const forKnown = await mc.nominate(shop.owner, shop.merchantId, known.phone).expect(201);
    const forUnknown = await mc.nominate(shop.owner, shop.merchantId, randomPhone()).expect(201);
    for (const res of [forKnown, forUnknown]) {
      expect(res.body.data).toMatchObject({
        status: 'PENDING',
        courierId: null,
        displayName: null,
        allBranches: true,
        storeIds: [],
      });
      expect(res.body.data.phone).toMatch(/^\*+[0-9]{4}$/);
    }
    expect(Object.keys(forKnown.body.data).sort()).toEqual(
      Object.keys(forUnknown.body.data).sort(),
    );
    expect(JSON.stringify(forKnown.body)).not.toContain(known.phone);
    const again = await mc.nominate(shop.owner, shop.merchantId, known.phone);
    expect([again.status, again.body.error.code]).toEqual([409, 'NOMINATION_EXISTS']);

    // Only the person with that verified phone sees it; only they can answer it.
    const mine = await listMine(known.auth).expect(200);
    expect(mine.body.data).toEqual([
      expect.objectContaining({ id: forKnown.body.data.id, merchantId: shop.merchantId }),
    ]);
    const stranger = await world.customer();
    expect((await listMine(stranger.auth).expect(200)).body.data).toEqual([]);
    const stolen = await mc.accept(stranger, forKnown.body.data.id);
    expect([stolen.status, stolen.body.error.code]).toEqual([404, 'NOMINATION_NOT_FOUND']);
    const unverified = await world.customer({ verified: false });
    const refused = await listMine(unverified.auth);
    expect([refused.status, refused.body.error.code]).toEqual([403, 'PHONE_NOT_VERIFIED']);

    // No phone number in audit metadata or outbox payloads.
    const audits = await prisma.auditLog.findMany({
      where: { resourceType: 'courier_nomination' },
    });
    expect(audits.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audits.map((a) => a.metadata))).not.toContain(known.phone.slice(1));
    const outbox = await prisma.outboxMessage.findMany({});
    expect(JSON.stringify(outbox.map((o) => o.payload))).not.toContain(known.phone.slice(1));
  });

  it('keeps a member limited to branches inside them', async () => {
    const limited = await mc.member(ops, shop.merchantId, 'MANAGER', [shop.storeId]);
    const staff = await mc.member(ops, shop.merchantId, 'STAFF');
    const phone = randomPhone();
    const everywhere = await mc.nominate(limited, shop.merchantId, phone, { allBranches: true });
    expect([everywhere.status, everywhere.body.error.code]).toEqual([403, 'FORBIDDEN']);
    const other = await mc.nominate(limited, shop.merchantId, phone, { storeIds: [secondStore] });
    expect([other.status, other.body.error.code]).toEqual([404, 'STORE_NOT_FOUND']);
    const own = await mc
      .nominate(limited, shop.merchantId, phone, { storeIds: [shop.storeId] })
      .expect(201);
    const outside = await mc.nominate(shop.owner, shop.merchantId, randomPhone(), {
      storeIds: [secondStore],
    });
    expect(outside.status).toBe(201);
    const seen = await http()
      .get(`${mc.base(shop.merchantId)}/nominations`)
      .set(limited)
      .expect(200);
    const ids = (seen.body.data as { id: string }[]).map((n) => n.id);
    expect(ids).toContain(own.body.data.id);
    expect(ids).not.toContain(outside.body.data.id);
    const hidden = await http()
      .post(`${mc.base(shop.merchantId)}/nominations/${outside.body.data.id}/revoke`)
      .set(limited);
    expect([hidden.status, hidden.body.error.code]).toEqual([404, 'NOMINATION_NOT_FOUND']);
    const noRight = await mc.nominate(staff, shop.merchantId, randomPhone());
    expect([noRight.status, noRight.body.error.code]).toEqual([403, 'FORBIDDEN']);
    const elsewhere = await ordering(world).pricedShop(ops);
    const foreign = await mc.nominate(elsewhere.shop.owner, shop.merchantId, randomPhone());
    expect([foreign.status, foreign.body.error.code]).toEqual([404, 'MERCHANT_NOT_FOUND']);
    const foreignStore = await mc.nominate(shop.owner, shop.merchantId, randomPhone(), {
      storeIds: [elsewhere.shop.storeId],
    });
    expect([foreignStore.status, foreignStore.body.error.code]).toEqual([404, 'STORE_NOT_FOUND']);
  });

  it('closes nominations: revoked, declined and expired ones cannot be accepted', async () => {
    const person = await world.customer();
    const first = await mc.nominate(shop.owner, shop.merchantId, person.phone).expect(201);
    await http()
      .post(`${mc.base(shop.merchantId)}/nominations/${first.body.data.id}/revoke`)
      .set(shop.owner)
      .expect(200);
    const revoked = await mc.accept(person, first.body.data.id);
    expect([revoked.status, revoked.body.error.code]).toEqual([409, 'NOMINATION_STATE_CONFLICT']);

    const second = await mc.nominate(shop.owner, shop.merchantId, person.phone).expect(201);
    await http()
      .post(`/api/v1/courier/nominations/${second.body.data.id}/decline`)
      .set(person.auth)
      .expect(200);
    const declined = await mc.accept(person, second.body.data.id);
    expect([declined.status, declined.body.error.code]).toEqual([409, 'NOMINATION_STATE_CONFLICT']);

    // Validity is the policy default of 7 days.
    const third = await mc.nominate(shop.owner, shop.merchantId, person.phone).expect(201);
    const row = await prisma.merchantCourierNomination.findUniqueOrThrow({
      where: { id: third.body.data.id },
    });
    const days = (row.expiresAt.getTime() - row.createdAt.getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(7);
    // The application cannot move the expiry; the database owner does, with the guard off.
    await expect(
      prisma.merchantCourierNomination.update({
        where: { id: row.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      }),
    ).rejects.toThrow(/immutable/);
    await asOwner([
      'ALTER TABLE merchant_courier_nominations DISABLE TRIGGER merchant_courier_nominations_guard',
      `UPDATE merchant_courier_nominations SET expires_at = now() - interval '1 second' WHERE id = '${row.id}'`,
      'ALTER TABLE merchant_courier_nominations ENABLE TRIGGER merchant_courier_nominations_guard',
    ]);
    const late = await mc.accept(person, third.body.data.id);
    expect([late.status, late.body.error.code]).toEqual([409, 'NOMINATION_EXPIRED']);
    expect((await listMine(person.auth).expect(200)).body.data).toEqual([]);
    const shown = await http()
      .get(`${mc.base(shop.merchantId)}/nominations`)
      .set(shop.owner)
      .expect(200);
    expect(shown.body.data).toContainEqual(
      expect.objectContaining({ id: third.body.data.id, status: 'EXPIRED' }),
    );
    // A new nomination for the number replaces the expired one.
    await mc.nominate(shop.owner, shop.merchantId, person.phone).expect(201);
    expect(
      await prisma.merchantCourierNomination.findUniqueOrThrow({ where: { id: row.id } }),
    ).toMatchObject({ status: 'EXPIRED' });
  });

  it('lets exactly one of concurrent accepts create the profile; Operations then decides', async () => {
    const person = await world.customer();
    const other = await ordering(world).pricedShop(ops);
    const a = await mc.nominate(shop.owner, shop.merchantId, person.phone, {
      storeIds: [shop.storeId],
    });
    const b = await mc.nominate(other.shop.owner, other.shop.merchantId, person.phone);
    const results = await Promise.all([
      mc.accept(person, a.body.data.id),
      mc.accept(person, a.body.data.id),
      mc.accept(person, b.body.data.id),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((r) => r.status !== 200)) {
      expect(r.status).toBe(409);
      expect(['NOMINATION_STATE_CONFLICT', 'COURIER_APPLICATION_EXISTS']).toContain(
        r.body.error.code,
      );
    }
    const winner = results.find((r) => r.status === 200)!.body.data;
    expect(winner).toMatchObject({ status: 'APPLIED', kind: 'MERCHANT' });
    const profile = await prisma.courierProfile.findUniqueOrThrow({
      where: { userId: person.userId },
      include: { stores: true },
    });
    expect(
      await prisma.merchantCourierNomination.count({
        where: { acceptedBy: person.userId, status: 'ACCEPTED' },
      }),
    ).toBe(1);
    if (profile.employerMerchantId === shop.merchantId) {
      expect(profile.stores.map((s) => s.storeId)).toEqual([shop.storeId]);
    } else {
      expect(profile.allBranches).toBe(true);
    }
    // Accepted: the merchant now sees the name and full phone.
    const employer = profile.employerMerchantId === shop.merchantId ? shop : other.shop;
    const listed = await http()
      .get(`${mc.base(employer.merchantId)}/nominations`)
      .set(employer.owner)
      .expect(200);
    expect(listed.body.data).toContainEqual(
      expect.objectContaining({
        status: 'ACCEPTED',
        phone: person.phone,
        courierId: person.userId,
        displayName: 'Customer',
      }),
    );
    await http()
      .post(`/api/v1/admin/couriers/${person.userId}/approve`)
      .set(ops)
      .send({ reason: 'Documents verified' })
      .expect(200);
    const view = await http().get(`/api/v1/admin/couriers/${person.userId}`).set(ops).expect(200);
    expect(view.body.data).toMatchObject({
      status: 'APPROVED',
      kind: 'MERCHANT',
      employerMerchantId: profile.employerMerchantId,
    });
    expect(view.body.data.employerName).toMatch(/^Shop /);
    const filtered = await http().get('/api/v1/admin/couriers?kind=MERCHANT').set(ops).expect(200);
    expect((filtered.body.data as { kind: string }[]).every((c) => c.kind === 'MERCHANT')).toBe(
      true,
    );
  });

  it('refuses a person who already has a courier profile', async () => {
    const platform = await world.courier(ops, geo.cityId);
    const n = await mc.nominate(shop.owner, shop.merchantId, platform.phone).expect(201);
    const res = await mc.accept(platform, n.body.data.id);
    expect([res.status, res.body.error.code]).toEqual([409, 'COURIER_APPLICATION_EXISTS']);
    expect(
      (await prisma.courierProfile.findUniqueOrThrow({ where: { userId: platform.userId } })).kind,
    ).toBe('PLATFORM');
  });

  it('ends an employment for good: no reinstatement, and the person may start again', async () => {
    const courier = await mc.merchantCourier(ops, shop, { online: true });
    const limited = await mc.member(ops, shop.merchantId, 'MANAGER', [shop.storeId]);
    const end = (auth: Auth) =>
      http()
        .post(`${mc.base(shop.merchantId)}/${courier.userId}/end`)
        .set(auth)
        .send({ reason: 'Left the business' });
    // An all-branches courier is outside a limited manager's scope.
    const hidden = await end(limited);
    expect([hidden.status, hidden.body.error.code]).toEqual([404, 'COURIER_NOT_FOUND']);
    const ended = await end(shop.owner).expect(200);
    expect(ended.body.data).toMatchObject({ status: 'SUSPENDED', availability: 'OFFLINE' });
    expect(ended.body.data.employmentEndedAt).not.toBeNull();
    expect(
      await prisma.userRoleGrant.count({ where: { userId: courier.userId, role: 'COURIER' } }),
    ).toBe(0);
    expect((await http().get('/api/v1/courier/me').set(courier.auth)).status).toBe(401);
    const again = await end(shop.owner);
    expect([again.status, again.body.error.code]).toEqual([409, 'COURIER_EMPLOYMENT_ENDED']);
    const reinstate = await http()
      .post(`/api/v1/admin/couriers/${courier.userId}/reinstate`)
      .set(ops)
      .send({ reason: 'Trying to bring back' });
    expect([reinstate.status, reinstate.body.error.code]).toEqual([
      409,
      'COURIER_EMPLOYMENT_ENDED',
    ]);

    // Then a platform application resets the kind, and Operations decides it anew.
    const applied = await http()
      .post('/api/v1/me/courier-application')
      .set(courier.account)
      .send({ cityId: geo.cityId, vehicleType: 'CAR' })
      .expect(201);
    expect(applied.body.data).toMatchObject({
      status: 'APPLIED',
      kind: 'PLATFORM',
      employerMerchantId: null,
      employmentEndedAt: null,
    });
  });

  it('the database keeps profiles, scopes and nominations consistent', async () => {
    const own = await mc.merchantCourier(ops, shop, { storeIds: [shop.storeId] });
    const other = await world.merchantWithStore(ops, geo);
    const platform = await world.courier(ops, geo.cityId);
    const profile = (sql: string, userId = own.userId) =>
      prisma.$executeRawUnsafe(`UPDATE courier_profiles SET ${sql} WHERE user_id = '${userId}'`);
    await expect(profile('employer_merchant_id = NULL')).rejects.toThrow(/employer_check/);
    await expect(profile("kind = 'PLATFORM'")).rejects.toThrow(/check/);
    await expect(profile('all_branches = true', platform.userId)).rejects.toThrow(/check/);
    await expect(profile('employment_ended_at = now()')).rejects.toThrow(/employment_check/);
    // A scope never names another merchant's branch.
    await expect(
      prisma.$executeRaw`INSERT INTO courier_profile_stores (user_id, store_id)
        VALUES (${own.userId}::uuid, ${other.storeId}::uuid)`,
    ).rejects.toThrow();

    const phone = randomPhone();
    const n = await mc.nominate(shop.owner, shop.merchantId, phone).expect(201);
    const nomination = (sql: string) =>
      prisma.$executeRawUnsafe(
        `UPDATE merchant_courier_nominations SET ${sql} WHERE id = '${n.body.data.id as string}'`,
      );
    await expect(nomination(`phone = '${randomPhone()}'`)).rejects.toThrow(/immutable/);
    await expect(nomination("expires_at = now() + interval '1 year'")).rejects.toThrow(/immutable/);
    await expect(nomination("status = 'ACCEPTED', responded_at = now()")).rejects.toThrow(
      /accepted_check/,
    );
    await expect(
      prisma.$executeRaw`INSERT INTO merchant_courier_nominations (id, merchant_id, phone,
          all_branches, store_ids, vehicle_type, expires_at, nominated_by, updated_at)
        SELECT gen_random_uuid(), merchant_id, phone, all_branches, store_ids, vehicle_type,
               expires_at, nominated_by, now()
          FROM merchant_courier_nominations WHERE id = ${n.body.data.id}::uuid`,
    ).rejects.toThrow(/one_pending/);
    await expect(
      prisma.$executeRaw`DELETE FROM merchant_courier_nominations WHERE id = ${n.body.data.id}::uuid`,
    ).rejects.toThrow();
  });
});
