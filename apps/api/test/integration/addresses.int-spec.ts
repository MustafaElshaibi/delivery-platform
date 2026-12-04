import type { INestApplication } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import request from 'supertest';
import { AddressQueries } from '../../src/modules/customers/customers.public.js';
import { MAX_ADDRESSES_PER_CUSTOMER } from '../../src/modules/customers/domain/address-rules.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';

const PASSWORD = 'correct horse battery staple';
const randomPhone = () => `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;
const SANAA = { lat: 15.369445, lng: 44.191006 };

describe('Customer addresses (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.$queryRaw`SELECT 1`;
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
  });

  afterAll(async () => {
    await app.close();
  });

  async function customer() {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({ phone: randomPhone(), password: PASSWORD, displayName: 'Address Tester' })
      .expect(201);
    const token = res.body.data.accessToken as string;
    return { userId: res.body.data.userId as string, auth: { Authorization: `Bearer ${token}` } };
  }

  const body = (overrides: Record<string, unknown> = {}) => ({
    label: 'Home',
    region: 'Aden',
    city: 'Aden',
    district: 'Crater',
    details: 'Hadda Street, next to Al-Saeed pharmacy, 3rd floor',
    location: SANAA,
    ...overrides,
  });

  it('creates, lists, edits and soft-deletes addresses; the first one is the default', async () => {
    const { auth } = await customer();
    const first = await http()
      .post('/api/v1/me/addresses')
      .set(auth)
      .send(body({ contactPhone: '0771234567', courierNotes: '  Call on arrival  ' }))
      .expect(201);
    expect(first.body.data).toMatchObject({
      label: 'Home',
      isDefault: true,
      contactPhone: '+967771234567', // normalised
      courierNotes: 'Call on arrival', // trimmed
      location: SANAA,
    });
    const second = await http()
      .post('/api/v1/me/addresses')
      .set(auth)
      .send(body({ label: 'Work' }))
      .expect(201);
    expect(second.body.data.isDefault).toBe(false);

    const edited = await http()
      .patch(`/api/v1/me/addresses/${second.body.data.id}`)
      .set(auth)
      .send({ label: 'Office', courierNotes: null })
      .expect(200);
    expect(edited.body.data).toMatchObject({ label: 'Office', courierNotes: null });

    await http().delete(`/api/v1/me/addresses/${first.body.data.id}`).set(auth).expect(200);
    const list = await http().get('/api/v1/me/addresses').set(auth).expect(200);
    expect(list.body.data.map((a: { label: string }) => a.label)).toEqual(['Office']);
    // Deleted rows remain for history and are never default.
    const deleted = await prisma.address.findUniqueOrThrow({ where: { id: first.body.data.id } });
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.isDefault).toBe(false);
  });

  it("another customer's address is indistinguishable from a missing one (404)", async () => {
    const owner = await customer();
    const intruder = await customer();
    const created = await http()
      .post('/api/v1/me/addresses')
      .set(owner.auth)
      .send(body())
      .expect(201);
    const id = created.body.data.id as string;

    for (const call of [
      http().get(`/api/v1/me/addresses/${id}`),
      http().patch(`/api/v1/me/addresses/${id}`).send({ label: 'Mine now' }),
      http().post(`/api/v1/me/addresses/${id}/default`),
      http().delete(`/api/v1/me/addresses/${id}`),
    ]) {
      const res = await call.set(intruder.auth).expect(404);
      expect(res.body.error.code).toBe('ADDRESS_NOT_FOUND');
    }
    expect((await http().get('/api/v1/me/addresses').set(intruder.auth)).body.data).toEqual([]);
    const untouched = await prisma.address.findUniqueOrThrow({ where: { id } });
    expect(untouched).toMatchObject({ label: 'Home', deletedAt: null });
  });

  it('keeps exactly one default, even under concurrent "set default" requests', async () => {
    const { auth, userId } = await customer();
    const ids: string[] = [];
    for (const label of ['A', 'B', 'C', 'D']) {
      const res = await http().post('/api/v1/me/addresses').set(auth).send(body({ label }));
      ids.push(res.body.data.id as string);
    }
    const results = await Promise.all(
      ids.map((id) => http().post(`/api/v1/me/addresses/${id}/default`).set(auth)),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    const defaults = await prisma.address.count({
      where: { userId, isDefault: true, deletedAt: null },
    });
    expect(defaults).toBe(1);

    // makeDefault on create moves the default too.
    const fresh = await http()
      .post('/api/v1/me/addresses')
      .set(auth)
      .send(body({ label: 'New', makeDefault: true }))
      .expect(201);
    const list = await http().get('/api/v1/me/addresses').set(auth);
    expect(list.body.data[0]).toMatchObject({ id: fresh.body.data.id, isDefault: true });
    expect(list.body.data.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
  });

  it('enforces the per-customer limit even with concurrent creates', async () => {
    const { auth, userId } = await customer();
    const results = await Promise.all(
      Array.from({ length: MAX_ADDRESSES_PER_CUSTOMER + 3 }, (_, i) =>
        http()
          .post('/api/v1/me/addresses')
          .set(auth)
          .send(body({ label: `Place ${i}` })),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(MAX_ADDRESSES_PER_CUSTOMER);
    const rejected = results.filter((r) => r.status !== 201);
    expect(rejected.every((r) => r.body.error.code === 'ADDRESS_LIMIT_REACHED')).toBe(true);
    expect(await prisma.address.count({ where: { userId, deletedAt: null } })).toBe(
      MAX_ADDRESSES_PER_CUSTOMER,
    );
  });

  it('validates input: pin range, null island, phone, text lengths, unknown fields', async () => {
    const { auth } = await customer();
    const post = (b: object) => http().post('/api/v1/me/addresses').set(auth).send(b);

    expect((await post(body({ location: { lat: 95, lng: 44 } }))).body.error.code).toBe(
      'VALIDATION_FAILED',
    );
    expect((await post(body({ location: { lat: 0, lng: 0 } }))).body.error.code).toBe(
      'INVALID_LOCATION',
    );
    expect((await post(body({ contactPhone: '12' }))).body.error.code).toBe('VALIDATION_FAILED');
    expect((await post(body({ contactPhone: '0000000' }))).body.error.code).toBe('INVALID_PHONE');
    expect((await post(body({ details: 'abc' }))).status).toBe(400);
    // Clients cannot set server-controlled fields.
    expect((await post(body({ userId: '00000000-0000-7000-8000-000000000000' }))).status).toBe(400);
    expect((await post(body({ isDefault: true }))).status).toBe(400);
  });

  it('holds a Yemeni address to its required fields, but not one saved before them', async () => {
    const { userId, auth } = await customer();
    const bare = { label: 'Home', details: 'Next to the old market', location: SANAA };
    const post = (b: object) => http().post('/api/v1/me/addresses').set(auth).send(b);

    const refused = await post({ ...bare, countryCode: 'YE', city: ' ' }).expect(422);
    expect(refused.body.error.code).toBe('ADDRESS_FIELDS_REQUIRED');
    expect(refused.body.error.details.map((d: { field: string }) => d.field)).toEqual([
      'region',
      'city',
      'district',
    ]);

    // An address from before the typed fields: renaming works, changing its place does not.
    const old = (await post(bare).expect(201)).body.data.id as string;
    await prisma.address.update({ where: { id: old }, data: { countryCode: 'YE' } });
    const patch = (b: object) => http().patch(`/api/v1/me/addresses/${old}`).set(auth).send(b);
    await patch({ label: 'Old home' }).expect(200);
    await patch({ details: 'Behind the old market' }).expect(422);
    await patch({ region: 'Aden', city: 'Aden', district: 'Crater' }).expect(200);

    const snapshot = await prisma.$transaction((tx) =>
      app.get(AddressQueries).snapshotFor(tx, userId, old),
    );
    expect(snapshot?.details).toBe('Aden, Crater — Next to the old market');

    for (const data of [{ countryCode: 'y1' }, { district: 'x'.repeat(81) }, { postalCode: '' }]) {
      await expect(prisma.address.update({ where: { id: old }, data })).rejects.toThrow();
    }

    const rules = await http().get('/api/v1/address-rules/ye').expect(200);
    expect(rules.body.data).toContainEqual({ name: 'district', required: true });
  });

  it('only accounts with the customer permission can manage addresses', async () => {
    const res = await http().get('/api/v1/me/addresses').expect(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');

    // A courier-only account (no CUSTOMER role) is refused.
    const { userId, auth } = await customer();
    await prisma.userRoleGrant.deleteMany({ where: { userId, role: 'CUSTOMER' } });
    await prisma.userRoleGrant.create({ data: { userId, role: 'COURIER' } });
    const forbidden = await http().get('/api/v1/me/addresses').set(auth).expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
  });

  it('the snapshot for ordering is owner-scoped and ignores deleted addresses', async () => {
    const owner = await customer();
    const other = await customer();
    const created = await http().post('/api/v1/me/addresses').set(owner.auth).send(body());
    const id = created.body.data.id as string;
    const queries = app.get(AddressQueries);

    const snapshot = await prisma.$transaction((tx) => queries.snapshotFor(tx, owner.userId, id));
    expect(snapshot).toMatchObject({ addressId: id, label: 'Home', location: SANAA });
    expect(await prisma.$transaction((tx) => queries.snapshotFor(tx, other.userId, id))).toBeNull();

    await http().delete(`/api/v1/me/addresses/${id}`).set(owner.auth).expect(200);
    expect(await prisma.$transaction((tx) => queries.snapshotFor(tx, owner.userId, id))).toBeNull();
  });
});
