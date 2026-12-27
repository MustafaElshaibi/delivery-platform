import type { INestApplication } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { ServiceAreaQueries } from '../../src/modules/geo/geo.public.js';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { unusedPhone } from '../helpers/phones.js';
import { newRegion } from '../helpers/hierarchy.js';
import { marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

const PASSWORD = 'correct horse battery staple';
const randomEmail = (prefix: string) => `${prefix}-${randomInt(0, 1e9)}@example.test`;

/** Closed GeoJSON ring for a lng/lat box. */
const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => [
  [minLng, minLat],
  [maxLng, minLat],
  [maxLng, maxLat],
  [minLng, maxLat],
  [minLng, minLat],
];
const polygon = (ring: number[][]) => ({ type: 'Polygon', coordinates: [ring] });

/** A large district and a small neighbourhood inside it (central Sana'a). */
const DISTRICT = box(44.1, 15.25, 44.3, 15.45);
const NEIGHBOURHOOD = box(44.18, 15.35, 44.22, 15.39);
const IN_BOTH = { lat: 15.37, lng: 44.2 };
const DISTRICT_ONLY = { lat: 15.3, lng: 44.15 };
const OUTSIDE = { lat: 15.6, lng: 44.2 };

describe('Geography: cities and service areas (real API + PostGIS)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let areas: ServiceAreaQueries;
  let admin: { Authorization: string };
  let marketId: string;
  let regionId: string;
  const http = () => request(app.getHttpServer());

  async function staffSession(role: 'SUPER_ADMIN' | 'OPS_ADMIN' | 'FINANCE' | 'SUPPORT') {
    const email = randomEmail(role.toLowerCase());
    await prisma.user.create({
      data: {
        email,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: role,
        roles: { create: [{ role }] },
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

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    areas = app.get(ServiceAreaQueries);
    await prisma.$queryRaw`SELECT 1`;
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    // Geo rows are reference data with no history yet: tests start from an empty map.
    // Branch coverage rows (T-GEO-008) point at areas; other suites set their own again.
    await prisma.$executeRawUnsafe('DELETE FROM store_coverage_areas');
    // An area that policy history names stays too (append-only), switched off.
    await prisma.$executeRawUnsafe(
      'DELETE FROM service_areas WHERE id NOT IN (SELECT service_area_id FROM policy_revisions WHERE service_area_id IS NOT NULL)',
    );
    await prisma.$executeRawUnsafe("UPDATE service_areas SET status = 'INACTIVE'");
    // Cities that branches, couriers or policy history still reference (other suites) stay; they are not in this
    // suite's markets.
    await prisma.$executeRawUnsafe(
      'DELETE FROM cities WHERE id NOT IN (SELECT city_id FROM stores UNION SELECT city_id FROM courier_profiles UNION SELECT city_id FROM policy_revisions WHERE city_id IS NOT NULL UNION SELECT city_id FROM service_areas)',
    );
    admin = await staffSession('SUPER_ADMIN');
    const market = await http()
      .post('/api/v1/admin/geo/markets')
      .set(admin)
      .send({
        code: `aden-${randomInt(0, 1e9)}`,
        name: 'Aden (test)',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: '100',
      })
      .expect(201);
    marketId = market.body.data.id as string;
    regionId = await newRegion(http, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  async function createCity(overrides: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/v1/admin/geo/cities')
      .set(admin)
      .send({
        code: `city-${randomInt(0, 1e9)}`,
        nameAr: 'صنعاء',
        nameEn: "Sana'a",
        timezone: 'Asia/Aden',
        marketId,
        regionId,
        ...overrides,
      })
      .expect(201);
    return res.body.data as { id: string; code: string; status: string };
  }

  async function createArea(cityId: string, name: string, ring: number[][], status = 'ACTIVE') {
    const res = await http()
      .post(`/api/v1/admin/geo/cities/${cityId}/service-areas`)
      .set(admin)
      .send({ name, boundary: polygon(ring), status })
      .expect(201);
    return res.body.data as {
      id: string;
      name: string;
      boundary: { type: string };
      areaKm2: number;
    };
  }

  it('manages markets: validation, uniqueness, and cities need one (D-004)', async () => {
    const code = `sanaa-${randomInt(0, 1e9)}`;
    const created = await http()
      .post('/api/v1/admin/geo/markets')
      .set(admin)
      .send({
        code,
        name: "Sana'a (test)",
        currencyCode: 'yer',
        countryCode: 'ye',
        cashRoundingMinor: '100',
      })
      .expect(201);
    expect(created.body.data).toMatchObject({
      code,
      currencyCode: 'YER',
      countryCode: 'YE',
      currencyExponent: 2,
      cashRoundingMinor: '100',
      status: 'INACTIVE',
    });
    const dup = await http()
      .post('/api/v1/admin/geo/markets')
      .set(admin)
      .send({ code, name: 'Dup', currencyCode: 'YER', countryCode: 'YE', cashRoundingMinor: '100' })
      .expect(409);
    expect(dup.body.error.code).toBe('MARKET_CODE_TAKEN');
    for (const [body, errorCode] of [
      [{ currencyCode: 'XXX', cashRoundingMinor: '100' }, 'UNSUPPORTED_CURRENCY'],
      [{ currencyCode: 'YER', cashRoundingMinor: '0' }, 'INVALID_CASH_ROUNDING'],
    ] as const) {
      const res = await http()
        .post('/api/v1/admin/geo/markets')
        .set(admin)
        .send({ code: `m-${randomInt(0, 1e9)}`, name: 'Bad', countryCode: 'YE', ...body })
        .expect(400);
      expect(res.body.error.code).toBe(errorCode);
    }
    // D-004 readiness: a market is activated only once it is configured.
    const newMarket = created.body.data.id as string;
    const notReady = await http()
      .patch(`/api/v1/admin/geo/markets/${newMarket}`)
      .set(admin)
      .send({ reason: 'test step', status: 'ACTIVE' });
    expect([notReady.status, notReady.body.error.code]).toEqual([409, 'MARKET_NOT_READY']);
    expect(notReady.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual([
      'cashLimit',
      'commission',
      'courierPayout',
      'deliveryFee',
    ]);
    const checklist = await http()
      .get(`/api/v1/admin/geo/markets/${newMarket}/readiness`)
      .set(admin)
      .expect(200);
    expect(checklist.body.data.ready).toBe(false);
    expect(checklist.body.data.items).toContainEqual(
      expect.objectContaining({ key: 'country', ok: true }),
    );
    await marketplace(app).configureMarket(newMarket);
    expect(
      (await http().get(`/api/v1/admin/geo/markets/${newMarket}/readiness`).set(admin).expect(200))
        .body.data,
    ).toMatchObject({ ready: true });
    const updated = await http()
      .patch(`/api/v1/admin/geo/markets/${newMarket}`)
      .set(admin)
      .send({ reason: 'test step', status: 'ACTIVE', cashRoundingMinor: '1000' })
      .expect(200);
    expect(updated.body.data).toMatchObject({ status: 'ACTIVE', cashRoundingMinor: '1000' });

    // A city must name an existing market.
    await http()
      .post('/api/v1/admin/geo/cities')
      .set(admin)
      .send({ code: `c-${randomInt(0, 1e9)}`, nameAr: 'x', nameEn: 'x', timezone: 'Asia/Aden' })
      .expect(400);
    const missing = await http()
      .post('/api/v1/admin/geo/cities')
      .set(admin)
      .send({
        code: `c-${randomInt(0, 1e9)}`,
        nameAr: 'x',
        nameEn: 'x',
        timezone: 'Asia/Aden',
        marketId: '0190a1b2-0000-7000-8000-000000000099',
        regionId,
      })
      .expect(404);
    expect(missing.body.error.code).toBe('MARKET_NOT_FOUND');
    // The database refuses a new city without a market even when the app is bypassed.
    await expect(
      prisma.$executeRaw`INSERT INTO cities (id, code, name_ar, name_en, timezone, updated_at)
        VALUES (gen_random_uuid(), ${`raw-${randomInt(0, 1e9)}`}, 'x', 'x', 'Asia/Aden', now())`,
    ).rejects.toThrow(/cities_(market|region)_required/);
  });

  it('any country can be added and served, not only the seeded ones (T-GEO-013)', async () => {
    const choices = (await http().get('/api/v1/admin/geo/choices').set(admin).expect(200)).body
      .data as {
      countries: {
        code: string;
        nameEn: string;
        nameAr: string;
        dialCode: string;
        timeZones: string[];
      }[];
      currencies: { code: string; exponent: number }[];
    };
    const digits = new Map(choices.currencies.map((c) => [c.code, c.exponent]));
    for (const [code, exponent] of Object.entries({
      EGP: 2,
      JOD: 3,
      IQD: 3,
      DJF: 0,
      INR: 2,
      EUR: 2,
    })) {
      expect([code, digits.get(code)]).toEqual([code, exponent]);
    }
    expect(choices.countries.length).toBeGreaterThan(200);
    expect(choices.countries.find((c) => c.code === 'EG')).toMatchObject({
      nameEn: 'Egypt',
      dialCode: '20',
      timeZones: ['Africa/Cairo'],
    });
    // Every suggested zone must be one the database accepts for a city.
    const zones = [...new Set(choices.countries.flatMap((c) => c.timeZones))];
    const unknown = await prisma.$queryRaw`
      SELECT z FROM unnest(${zones}::text[]) z
       WHERE z NOT IN (SELECT name FROM pg_timezone_names)`;
    expect(unknown).toEqual([]);

    const add = (c: (typeof choices.countries)[number]) =>
      http().post('/api/v1/admin/geo/countries').set(admin).send({
        code: c.code,
        nameEn: c.nameEn,
        nameAr: c.nameAr,
        dialCode: c.dialCode,
        defaultLanguage: 'en',
      });
    const added = new Set((await prisma.country.findMany()).map((c) => c.code));
    const fresh = choices.countries.find((c) => !added.has(c.code) && c.code !== 'EG')!;
    const first = await add(fresh);
    expect([first.status, first.body.data.status]).toEqual([201, 'INACTIVE']);
    const again = await add(fresh);
    expect([again.status, again.body.error.code]).toEqual([409, 'COUNTRY_EXISTS']);
    await prisma.country.delete({ where: { code: fresh.code } });

    // Egypt from nothing to an area where customers can order. Earlier runs may have added it.
    expect([201, 409]).toContain(
      (await add(choices.countries.find((c) => c.code === 'EG')!)).status,
    );
    const code = `eg-${randomInt(0, 1e9)}`;
    const post = async (path: string, body: object) =>
      (await http().post(`/api/v1/admin/geo/${path}`).set(admin).send(body).expect(201)).body.data;
    const on = (path: string) =>
      http()
        .patch(`/api/v1/admin/geo/${path}`)
        .set(admin)
        .send({ status: 'ACTIVE', ...(path.startsWith('countries') ? { reason: 'Launch' } : {}) })
        .expect(200);
    await on('countries/EG');
    const region = await post('countries/EG/regions', { code, nameEn: 'Cairo', nameAr: 'القاهرة' });
    await on(`regions/${region.id}`);
    const market = await post('markets', {
      code,
      name: 'Egypt',
      currencyCode: 'EGP',
      countryCode: 'EG',
      cashRoundingMinor: '100',
    });
    expect(market).toMatchObject({ currencyCode: 'EGP', currencyExponent: 2 });
    const city = await post('cities', {
      code,
      nameEn: 'Cairo',
      nameAr: 'القاهرة',
      timezone: 'Africa/Cairo',
      marketId: market.id,
      regionId: region.id,
    });
    await on(`cities/${city.id}`);
    const area = await post(`cities/${city.id}/service-areas`, {
      name: 'Downtown',
      boundary: polygon(box(31.23, 30.04, 31.26, 30.06)),
    });
    await on(`service-areas/${area.id}`);
    const near = await prisma.serviceArea.findUniqueOrThrow({ where: { id: area.id } });
    expect(near.status).toBe('ACTIVE');
  });

  it('country → region → city: seeded countries, top-down activation, consistent countries (D-004)', async () => {
    const countries = await http().get('/api/v1/admin/geo/countries').set(admin).expect(200);
    const codes = countries.body.data.map((c: { code: string }) => c.code);
    expect(codes).toEqual(expect.arrayContaining(['YE', 'SA', 'AE', 'OM', 'QA', 'KW', 'BH']));
    expect(countries.body.data.find((c: { code: string }) => c.code === 'BH')).toMatchObject({
      dialCode: '973',
      defaultLanguage: 'ar',
    });

    // Bahrain stays inactive in these tests: nothing below it can be activated.
    const bh = await http()
      .patch('/api/v1/admin/geo/countries/BH')
      .set(admin)
      .send({ reason: 'test step', status: 'INACTIVE' })
      .expect(200);
    expect(bh.body.data.status).toBe('INACTIVE');
    const activeRegion = await http()
      .post('/api/v1/admin/geo/countries/BH/regions')
      .set(admin)
      .send({
        code: `cap-${randomInt(0, 1e9)}`,
        nameEn: 'Capital',
        nameAr: 'العاصمة',
        status: 'ACTIVE',
      });
    expect([activeRegion.status, activeRegion.body.error.code]).toEqual([409, 'PARENT_INACTIVE']);
    const bhRegion = (
      await http()
        .post('/api/v1/admin/geo/countries/BH/regions')
        .set(admin)
        .send({ code: `cap-${randomInt(0, 1e9)}`, nameEn: 'Capital', nameAr: 'العاصمة' })
        .expect(201)
    ).body.data.id as string;
    const dupCode = `dup-${randomInt(0, 1e9)}`;
    await http()
      .post('/api/v1/admin/geo/countries/BH/regions')
      .set(admin)
      .send({ code: dupCode, nameEn: 'A', nameAr: 'أ' })
      .expect(201);
    const dup = await http()
      .post('/api/v1/admin/geo/countries/BH/regions')
      .set(admin)
      .send({ code: dupCode, nameEn: 'B', nameAr: 'ب' });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'REGION_CODE_TAKEN']);

    // A Bahraini market (3-decimal currency, ISO 4217) cannot be activated in an inactive country.
    const bhd = await http()
      .post('/api/v1/admin/geo/markets')
      .set(admin)
      .send({
        code: `bh-${randomInt(0, 1e9)}`,
        name: 'Bahrain (test)',
        currencyCode: 'BHD',
        countryCode: 'BH',
        cashRoundingMinor: '5',
      })
      .expect(201);
    expect(bhd.body.data).toMatchObject({ currencyExponent: 3, countryCode: 'BH' });
    const early = await http()
      .patch(`/api/v1/admin/geo/markets/${bhd.body.data.id as string}`)
      .set(admin)
      .send({ reason: 'test step', status: 'ACTIVE' });
    expect([early.status, early.body.error.code]).toEqual([409, 'PARENT_INACTIVE']);
    const moved = await http()
      .patch(`/api/v1/admin/geo/markets/${bhd.body.data.id as string}`)
      .set(admin)
      .send({ countryCode: 'SA' });
    expect([moved.status, moved.body.error.code]).toEqual([409, 'COUNTRY_FIXED']);

    // A Yemeni market's city cannot sit in a Bahraini region (app check and database trigger).
    const mismatch = await http()
      .post('/api/v1/admin/geo/cities')
      .set(admin)
      .send({
        code: `x-${randomInt(0, 1e9)}`,
        nameAr: 'x',
        nameEn: 'x',
        timezone: 'Asia/Aden',
        marketId,
        regionId: bhRegion,
      });
    expect([mismatch.status, mismatch.body.error.code]).toEqual([
      400,
      'REGION_NOT_IN_MARKET_COUNTRY',
    ]);
    const city = await createCity();
    await expect(
      prisma.$executeRaw`UPDATE cities SET region_id = ${bhRegion}::uuid WHERE id = ${city.id}::uuid`,
    ).rejects.toThrow(/not in the market country/);
    const refused = await http()
      .patch(`/api/v1/admin/geo/cities/${city.id}`)
      .set(admin)
      .send({ regionId: bhRegion });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'REGION_FIXED']);

    // An inactive region keeps its cities inactive; deactivating a region with active cities is refused.
    const quiet = await newRegion(http, admin, { status: 'INACTIVE' });
    const sleepy = await createCity({ regionId: quiet });
    const wake = await http()
      .patch(`/api/v1/admin/geo/cities/${sleepy.id}`)
      .set(admin)
      .send({ status: 'ACTIVE' });
    expect([wake.status, wake.body.error.code]).toEqual([409, 'PARENT_INACTIVE']);
    await http()
      .patch(`/api/v1/admin/geo/cities/${city.id}`)
      .set(admin)
      .send({ status: 'ACTIVE' })
      .expect(200);
    const busy = await http()
      .patch(`/api/v1/admin/geo/regions/${regionId}`)
      .set(admin)
      .send({ status: 'INACTIVE' });
    expect([busy.status, busy.body.error.code]).toEqual([409, 'CHILDREN_ACTIVE']);
    expect(
      await prisma.auditLog.count({ where: { action: 'geo.region_created' } }),
    ).toBeGreaterThan(0);
  });

  it('only geo.manage holders can manage geography', async () => {
    const customer = await http()
      .post('/api/v1/auth/register')
      .send({ phone: await unusedPhone(prisma), password: PASSWORD, displayName: 'Geo Customer' })
      .expect(201);
    await http()
      .get('/api/v1/admin/geo/cities')
      .set('Authorization', `Bearer ${customer.body.data.accessToken as string}`)
      .expect(403);
    for (const role of ['FINANCE', 'SUPPORT'] as const) {
      const staff = await staffSession(role);
      const denied = await http().post('/api/v1/admin/geo/cities').set(staff).send({}).expect(403);
      expect(denied.body.error.code).toBe('FORBIDDEN');
    }
    await http().get('/api/v1/admin/geo/cities').set(admin).expect(200);

    // D-017c: Operations manages coverage day to day.
    const ops = await staffSession('OPS_ADMIN');
    const created = await http()
      .post('/api/v1/admin/geo/cities')
      .set(ops)
      .send({
        code: `ops-${randomInt(0, 1e9)}`,
        nameAr: 'عدن',
        nameEn: 'Aden',
        timezone: 'Asia/Aden',
        marketId,
        regionId,
      })
      .expect(201);
    await http()
      .post(`/api/v1/admin/geo/cities/${created.body.data.id as string}/service-areas`)
      .set(ops)
      .send({ name: 'Ops area', boundary: polygon(box(45.0, 12.75, 45.05, 12.8)) })
      .expect(201);
  });

  it('creates and updates cities with validation, uniqueness and audit', async () => {
    const city = await createCity();
    expect(city.status).toBe('INACTIVE');

    const dup = await http()
      .post('/api/v1/admin/geo/cities')
      .set(admin)
      .send({
        code: city.code,
        nameAr: 'x',
        nameEn: 'x',
        timezone: 'Asia/Aden',
        marketId,
        regionId,
      })
      .expect(409);
    expect(dup.body.error.code).toBe('CITY_CODE_TAKEN');

    for (const [body, code] of [
      [{ timezone: 'Mars/Olympus' }, 'INVALID_TIMEZONE'],
      // Intl accepts any letter case; PostgreSQL's zone list does not. Must be a 400, not a 500.
      [{ timezone: 'asia/aden' }, 'INVALID_TIMEZONE'],
      [{ code: 'Bad Code' }, 'INVALID_CITY'],
    ] as const) {
      const res = await http()
        .post('/api/v1/admin/geo/cities')
        .set(admin)
        .send({
          code: `c-${randomInt(0, 1e9)}`,
          nameAr: 'x',
          nameEn: 'x',
          timezone: 'Asia/Aden',
          marketId,
          regionId,
          ...body,
        })
        .expect(400);
      expect(res.body.error.code).toBe(code);
    }

    const updated = await http()
      .patch(`/api/v1/admin/geo/cities/${city.id}`)
      .set(admin)
      .send({ status: 'ACTIVE', nameEn: '  Sanaa  ' })
      .expect(200);
    expect(updated.body.data).toMatchObject({ status: 'ACTIVE', nameEn: 'Sanaa' });
    await http().patch(`/api/v1/admin/geo/cities/${city.id}`).set(admin).send({}).expect(400);

    const audit = await prisma.auditLog.findMany({
      where: { resourceType: 'city', resourceId: city.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual(['geo.city_created', 'geo.city_updated']);

    // The database refuses an unknown time zone even when the application is bypassed.
    await expect(
      prisma.$executeRaw`INSERT INTO cities (id, code, name_ar, name_en, timezone, updated_at)
        VALUES (gen_random_uuid(), ${`raw-${randomInt(0, 1e9)}`}, 'x', 'x', 'Not/AZone', now())`,
    ).rejects.toThrow(/unknown time zone/);
  });

  it('stores a GeoJSON Polygon as a MultiPolygon with its geodesic area', async () => {
    const city = await createCity();
    const area = await createArea(city.id, 'Neighbourhood', NEIGHBOURHOOD, 'INACTIVE');
    expect(area.boundary.type).toBe('MultiPolygon');
    // 0.04° × 0.04° at latitude ~15.4° ≈ 4.29 km × 4.42 km ≈ 19 km².
    expect(area.areaKm2).toBeGreaterThan(17);
    expect(area.areaKm2).toBeLessThan(21);

    const listed = await http()
      .get(`/api/v1/admin/geo/cities/${city.id}/service-areas`)
      .set(admin)
      .expect(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].boundary.coordinates[0][0][0]).toEqual([44.18, 15.35]);
  });

  it('finds the most specific active area; swapped lat/lng is not covered', async () => {
    const city = await createCity({ status: 'ACTIVE' });
    const district = await createArea(city.id, 'District', DISTRICT);
    const neighbourhood = await createArea(city.id, 'Neighbourhood', NEIGHBOURHOOD);

    expect((await areas.findAreaFor(IN_BOTH))?.areaId).toBe(neighbourhood.id);
    expect(await areas.findAreaFor(DISTRICT_ONLY)).toMatchObject({
      areaId: district.id,
      areaName: 'District',
      cityId: city.id,
      cityCode: city.code,
      timezone: 'Asia/Aden',
      marketId,
    });
    expect(await areas.findAreaFor(OUTSIDE)).toBeNull();
    // The classic bug: lat and lng swapped lands in Europe, which is not served.
    expect(await areas.findAreaFor({ lat: IN_BOTH.lng, lng: IN_BOTH.lat })).toBeNull();

    // Deactivating the neighbourhood falls back to the district.
    await http()
      .patch(`/api/v1/admin/geo/service-areas/${neighbourhood.id}`)
      .set(admin)
      .send({ status: 'INACTIVE' })
      .expect(200);
    expect((await areas.findAreaFor(IN_BOTH))?.areaId).toBe(district.id);

    // An inactive city serves nothing.
    await http()
      .patch(`/api/v1/admin/geo/cities/${city.id}`)
      .set(admin)
      .send({ status: 'INACTIVE' })
      .expect(200);
    expect(await areas.isCovered(IN_BOTH)).toBe(false);
  });

  it('reshaping an area changes coverage; names stay unique per city', async () => {
    const city = await createCity({ status: 'ACTIVE' });
    const area = await createArea(city.id, 'Reshaped', NEIGHBOURHOOD);
    await createArea(city.id, 'Other', box(44.5, 15.5, 44.6, 15.6), 'INACTIVE');
    expect(await areas.isCovered(DISTRICT_ONLY)).toBe(false);

    const reshaped = await http()
      .patch(`/api/v1/admin/geo/service-areas/${area.id}`)
      .set(admin)
      .send({ boundary: polygon(DISTRICT) })
      .expect(200);
    expect(reshaped.body.data.areaKm2).toBeGreaterThan(400);
    expect((await areas.findAreaFor(DISTRICT_ONLY))?.areaId).toBe(area.id);

    const dupCreate = await http()
      .post(`/api/v1/admin/geo/cities/${city.id}/service-areas`)
      .set(admin)
      .send({ name: 'Other', boundary: polygon(NEIGHBOURHOOD) })
      .expect(409);
    expect(dupCreate.body.error.code).toBe('SERVICE_AREA_NAME_TAKEN');
    const dupRename = await http()
      .patch(`/api/v1/admin/geo/service-areas/${area.id}`)
      .set(admin)
      .send({ name: 'Other' })
      .expect(409);
    expect(dupRename.body.error.code).toBe('SERVICE_AREA_NAME_TAKEN');

    await http()
      .patch('/api/v1/admin/geo/service-areas/0190a1b2-0000-7000-8000-000000000099')
      .set(admin)
      .send({ name: 'Ghost' })
      .expect(404);
    const audit = await prisma.auditLog.count({
      where: { resourceType: 'service_area', resourceId: area.id, action: 'geo.area_updated' },
    });
    expect(audit).toBe(1);
  });

  it('rejects invalid shapes in the application and in the database', async () => {
    const city = await createCity();
    const bowtie = [
      [44.0, 15.0],
      [44.1, 15.1],
      [44.1, 15.0],
      [44.0, 15.1],
      [44.0, 15.0],
    ];
    const res = await http()
      .post(`/api/v1/admin/geo/cities/${city.id}/service-areas`)
      .set(admin)
      .send({ name: 'Bowtie', boundary: polygon(bowtie) })
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_BOUNDARY');
    expect(res.body.error.details[0].issue).toMatch(/Self-intersection/i);

    const open = await http()
      .post(`/api/v1/admin/geo/cities/${city.id}/service-areas`)
      .set(admin)
      .send({ name: 'Open', boundary: polygon(NEIGHBOURHOOD.slice(0, 4)) })
      .expect(400);
    expect(open.body.error.code).toBe('INVALID_BOUNDARY');

    await expect(
      prisma.$executeRaw`INSERT INTO service_areas (city_id, name, boundary)
        VALUES (${city.id}::uuid, 'Raw bowtie',
          extensions.ST_Multi(extensions.ST_GeomFromText(
            'POLYGON((44 15, 44.1 15.1, 44.1 15, 44 15.1, 44 15))', 4326))::extensions.geography)`,
    ).rejects.toThrow(/service_areas_boundary_valid_check/);
    expect(await prisma.serviceArea.count({ where: { cityId: city.id } })).toBe(0);
  });

  it('accepts detailed boundaries above the global 100 kB body limit, only on geo routes', async () => {
    const city = await createCity();
    // 5 000-vertex circle at full double precision ≈ 190 kB of JSON (> 100 kB, < 512 kB).
    const n = 5_000;
    const circle = Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return [44.2 + 0.05 * Math.cos(a) + 1e-13, 15.37 + 0.05 * Math.sin(a) + 1e-13];
    });
    circle.push(circle[0]!);
    const body = { name: 'Detailed', boundary: polygon(circle) };
    expect(JSON.stringify(body).length).toBeGreaterThan(100 * 1024);
    const res = await http()
      .post(`/api/v1/admin/geo/cities/${city.id}/service-areas`)
      .set(admin)
      .send(body)
      .expect(201);
    expect(res.body.data.areaKm2).toBeGreaterThan(25);

    // Every other route keeps the 100 kB limit.
    const big = await http()
      .post('/api/v1/auth/login')
      .send({
        identifier: 'x@example.test',
        password: 'x'.repeat(150 * 1024),
        clientType: 'ADMIN_WEB',
      })
      .expect(413);
    expect(big.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    // And geo routes still have a ceiling.
    const huge = await http()
      .post(`/api/v1/admin/geo/cities/${city.id}/service-areas`)
      .set(admin)
      .send({ name: 'Huge', boundary: polygon(circle), padding: 'x'.repeat(600 * 1024) })
      .expect(413);
    expect(huge.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('point lookups use the GiST index', async () => {
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRaw<{ 'QUERY PLAN': string }[]>`
        EXPLAIN SELECT id FROM service_areas
         WHERE extensions.ST_Covers(boundary,
           extensions.ST_SetSRID(extensions.ST_MakePoint(44.2, 15.37), 4326)::extensions.geography)`;
    });
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('service_areas_boundary_gist');
  });

  it('only a super administrator activates or deactivates a country or market, with a reason (session 28)', async () => {
    const ops = await staffSession('OPS_ADMIN');
    const created = await http()
      .post('/api/v1/admin/geo/markets')
      .set(ops)
      .send({
        code: `act-${randomInt(0, 1e9)}`,
        name: 'Activation (test)',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: '100',
      })
      .expect(201);
    const id = created.body.data.id as string;
    await marketplace(app).configureMarket(id);
    const patch = (auth: Record<string, string>, body: object) =>
      http().patch(`/api/v1/admin/geo/markets/${id}`).set(auth).send(body);

    // Operations still manage the market's other settings, but never its activation.
    await patch(ops, { name: 'Renamed by Operations' }).expect(200);
    await patch(ops, { status: 'INACTIVE' }).expect(200); // no change: nothing to authorize
    const denied = await patch(ops, { status: 'ACTIVE', reason: 'launch' });
    expect([denied.status, denied.body.error.code]).toEqual([403, 'ACTIVATION_NOT_PERMITTED']);
    const country = await http()
      .patch('/api/v1/admin/geo/countries/BH') // kept inactive by this suite
      .set(ops)
      .send({ status: 'ACTIVE', reason: 'expansion' });
    expect([country.status, country.body.error.code]).toEqual([403, 'ACTIVATION_NOT_PERMITTED']);

    // The super administrator needs a reason, and passing readiness.
    const noReason = await patch(admin, { status: 'ACTIVE' });
    expect([noReason.status, noReason.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
    expect((await prisma.market.findUniqueOrThrow({ where: { id } })).status).toBe('INACTIVE');
    await patch(admin, { status: 'ACTIVE', reason: 'Pilot launch approved' }).expect(200);
    const activated = await prisma.auditLog.findFirstOrThrow({
      where: { resourceId: id, action: 'geo.market_activated' },
    });
    expect(activated.metadata).toMatchObject({ reason: 'Pilot launch approved' });
    expect((activated.metadata as { readiness: { key: string; ok: boolean }[] }).readiness).toEqual(
      expect.arrayContaining([
        { key: 'country', ok: true },
        { key: 'verificationProvider', ok: true },
        { key: 'cashLimit', ok: true },
      ]),
    );
    await patch(admin, { status: 'INACTIVE', reason: 'Paused for review' }).expect(200);
    expect(
      await prisma.auditLog.count({ where: { resourceId: id, action: 'geo.market_deactivated' } }),
    ).toBe(1);
  });

  it('deactivating a market stops new business but lets existing orders finish', async () => {
    const world = marketplace(app);
    const orders = ordering(world);
    const ops = await world.staff('OPS_ADMIN');
    const priced = await orders.pricedShop(ops);
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    const marketId = priced.geo.marketId;
    await http()
      .patch(`/api/v1/admin/geo/markets/${marketId}`)
      .set(admin)
      .send({ status: 'INACTIVE', reason: 'Paused for review' })
      .expect(200);
    try {
      // No new business: the branch is not listed anymore.
      await http().get(`/api/v1/stores/${priced.shop.storeId}`).expect(404);
      // The order already placed goes on: the branch accepts it and the customer still sees it.
      await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
      await http().get(`/api/v1/orders/${placed.orderId}`).set(placed.customer.auth).expect(200);
    } finally {
      await http()
        .patch(`/api/v1/admin/geo/markets/${marketId}`)
        .set(admin)
        .send({ status: 'ACTIVE', reason: 'Review done' })
        .expect(200);
    }
  });
});
