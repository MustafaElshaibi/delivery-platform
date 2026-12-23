import { newRegion } from './hierarchy.js';
import { offerStoreTypes } from './store-types.js';
import type { INestApplication } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { randomPhone, unusedPhone } from './phones.js';
import { secondFactor } from './merchant-mfa.js';

/**
 * Builds marketplace data through the real API for Phase 4+ integration tests: platform staff,
 * a market with a city and a service area, an approved merchant with an open branch, its owner,
 * and customers. Business data is never written with raw SQL (triggers and rules apply).
 */

export type Auth = { Authorization: string };
export const PASSWORD = 'integration long passphrase';
export const rand = () => randomInt(0, 1e9);
export { randomPhone };

/** A 0.1° × 0.1° square around Crater, Aden; CRATER is inside it, OUTSIDE is not. */
export const AREA_BOX = { minLng: 45.0, minLat: 12.75, maxLng: 45.1, maxLat: 12.85 };
export const CRATER = { lat: 12.7797, lng: 45.0367 };
export const OUTSIDE = { lat: 13.5, lng: 44.5 };

export function marketplace(app: INestApplication) {
  const http = () => request(app.getHttpServer());
  const prisma = app.get(PrismaService);

  /** A branch's market. Suites share one test box, so addresses there name it (DC-003). */
  const storeMarket = async (storeId: string): Promise<string> => {
    const store = await prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { merchant: { select: { marketId: true } } },
    });
    return store.merchant.marketId;
  };

  async function staff(role: 'OPS_ADMIN' | 'FINANCE' | 'SUPPORT' | 'SUPER_ADMIN'): Promise<Auth> {
    const email = `${role.toLowerCase()}-${rand()}@example.test`;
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

  /** One Finance session per world, for market configuration (pricing, cash limit). */
  let financeSession: Promise<Auth> | undefined;
  const finance = () => (financeSession ??= staff('FINANCE'));

  /** One SUPER_ADMIN session per world: only they activate countries and markets (session 28). */
  let superSession: Promise<Auth> | undefined;
  const superAdmin = () => (superSession ??= staff('SUPER_ADMIN'));

  /**
   * Configures a market the way activation requires (D-004 readiness): fixture default pricing
   * (fee 500.00 YER, commission 10 %, courier pay 600.00 YER per delivery; development values,
   * never production) and a fixture courier cash limit. Suites that need other fees add newer rule
   * versions, which win.
   */
  async function configureMarket(marketId: string, currency = 'YER') {
    const auth = await finance();
    await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(auth)
      .send({ scope: 'MARKET', scopeId: marketId, deliveryFeeMinor: '50000', fixture: true })
      .expect(201);
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(auth)
      .send({
        scope: 'MARKET',
        scopeId: marketId,
        strategy: 'PERCENTAGE',
        rateBps: 1000,
        fixture: true,
      })
      .expect(201);
    await http()
      .post('/api/v1/admin/courier-payout-rules')
      .set(auth)
      .send({
        scope: 'MARKET',
        scopeId: marketId,
        strategy: 'FIXED',
        baseMinor: '60000',
        fixture: true,
      })
      .expect(201);
    await marketCashLimit(auth, marketId, currency);
  }

  /**
   * Active market (YER by default, cash rounding 100) configured for activation, active city and an active
   * service area.
   */
  async function geography(ops: Auth, currencyCode = 'YER') {
    const code = `t-${rand()}`;
    const market = await http()
      .post('/api/v1/admin/geo/markets')
      .set(ops)
      .send({ code, name: code, currencyCode, countryCode: 'YE', cashRoundingMinor: '100' })
      .expect(201);
    const marketId = market.body.data.id as string;
    await offerStoreTypes(app, ops, marketId);
    const regionId = await newRegion(http, ops);
    await configureMarket(marketId, currencyCode);
    await http()
      .patch(`/api/v1/admin/geo/markets/${marketId}`)
      .set(await superAdmin())
      .send({ reason: 'test step', status: 'ACTIVE' })
      .expect(200);
    const city = await http()
      .post('/api/v1/admin/geo/cities')
      .set(ops)
      .send({
        code,
        nameAr: 'عدن',
        nameEn: 'Aden',
        timezone: 'Asia/Aden',
        marketId,
        regionId,
        status: 'ACTIVE',
      })
      .expect(201);
    const cityId = city.body.data.id as string;
    const b = AREA_BOX;
    const area = await http()
      .post(`/api/v1/admin/geo/cities/${cityId}/service-areas`)
      .set(ops)
      .send({
        name: `Crater ${code}`,
        status: 'ACTIVE',
        boundary: {
          type: 'Polygon',
          coordinates: [
            [
              [b.minLng, b.minLat],
              [b.maxLng, b.minLat],
              [b.maxLng, b.maxLat],
              [b.minLng, b.maxLat],
              [b.minLng, b.minLat],
            ],
          ],
        },
      })
      .expect(201);
    return { marketId, cityId, areaId: area.body.data.id as string };
  }

  /** Approved merchant, one ACTIVE branch open all week, and its signed-in owner. */
  async function merchantWithStore(
    ops: Auth,
    geo: { marketId: string; cityId: string },
    options: { kind?: string; minimumOrderMinor?: string } = {},
  ) {
    const m = await http()
      .post('/api/v1/admin/merchants')
      .set(ops)
      .send({ name: `Shop ${rand()}`, marketId: geo.marketId })
      .expect(201);
    const merchantId = m.body.data.id as string;
    await http()
      .post(`/api/v1/admin/merchants/${merchantId}/status`)
      .set(ops)
      .send({ status: 'ACTIVE', reason: 'approved for tests' })
      .expect(200);
    const s = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/stores`)
      .set(ops)
      .send({
        name: `Branch ${rand()}`,
        kind: options.kind ?? 'RESTAURANT',
        cityId: geo.cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: CRATER,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      })
      .expect(201);
    const storeId = s.body.data.id as string;
    // Coverage is explicit (T-GEO-008): these test branches serve their whole city.
    await http()
      .put(`/api/v1/admin/stores/${storeId}/coverage`)
      .set(ops)
      .send({ mode: 'CITY_WIDE', reason: 'test branch serves its city' })
      .expect(200);
    const email = `owner-${rand()}@example.test`;
    const inv = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/invitations`)
      .set(ops)
      .send({ email, role: 'OWNER', allBranches: true })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: inv.body.data.token, password: PASSWORD, displayName: 'Owner' })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    const owner = await secondFactor(app, email, login.body.data);
    const allWeek = Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek,
      opens: '00:00',
      closes: '24:00',
    }));
    await http()
      .put(`/api/v1/merchant/stores/${storeId}/hours`)
      .set(owner)
      .send({ intervals: allWeek })
      .expect(200);
    if (options.minimumOrderMinor) {
      await http()
        .patch(`/api/v1/merchant/stores/${storeId}`)
        .set(owner)
        .send({ minimumOrderMinor: options.minimumOrderMinor })
        .expect(200);
    }
    await http()
      .post(`/api/v1/merchant/stores/${storeId}/status`)
      .set(owner)
      .send({ status: 'ACTIVE' })
      .expect(200);
    return { merchantId, storeId, owner };
  }

  /** A customer account; phone verified unless `verified: false` (D-021 needs it to order). */
  async function customer(options: { verified?: boolean } = {}) {
    const phone = await unusedPhone(prisma);
    const res = await http()
      .post('/api/v1/auth/register')
      .send({ phone, password: PASSWORD, displayName: 'Customer' })
      .expect(201);
    const userId = res.body.data.userId as string;
    if (options.verified !== false) {
      // Identity's OTP flow is covered by identity.int-spec; here only its outcome matters.
      await prisma.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } });
    }
    return {
      userId,
      phone,
      auth: { Authorization: `Bearer ${res.body.data.accessToken as string}` },
    };
  }

  /**
   * An approved platform courier in `cityId`, signed in to the courier app. Optionally online at
   * `location` (a fresh fix, usable for dispatch).
   */
  async function courier(
    ops: Auth,
    cityId: string,
    options: { online?: boolean; location?: { lat: number; lng: number } } = {},
  ) {
    const applicant = await customer();
    await http()
      .post('/api/v1/me/courier-application')
      .set(applicant.auth)
      .send({ cityId, vehicleType: 'MOTORCYCLE' })
      .expect(201);
    await http()
      .post(`/api/v1/admin/couriers/${applicant.userId}/approve`)
      .set(ops)
      .send({ reason: 'Documents verified' })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: applicant.phone, password: PASSWORD, clientType: 'COURIER_APP' })
      .expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    if (options.online) {
      await http()
        .put('/api/v1/courier/me/availability')
        .set(auth)
        .send({ available: true })
        .expect(200);
    }
    if (options.location) {
      await http()
        .post('/api/v1/courier/me/location')
        .set(auth)
        .send({ ...options.location, recordedAt: new Date().toISOString() })
        .expect(200);
    }
    return { userId: applicant.userId, phone: applicant.phone, auth };
  }

  /**
   * A fixture courier cash limit for a market (D-012): without one the market takes no cash
   * orders. Test value only; production limits are entered by Finance.
   */
  async function marketCashLimit(financeAuth: Auth, marketId: string, currency = 'YER') {
    const path = `/api/v1/admin/policies/courier.cash_limit/scopes/MARKET?subjectId=${marketId}`;
    const current = await http().get(path).set(financeAuth).expect(200);
    await http()
      .put(path)
      .set(financeAuth)
      .send({
        value: { limit: { amountMinor: '100000000', currency } },
        reason: 'Integration test limit',
        expectedRevision: current.body.data.revision,
      })
      .expect(200);
  }

  return {
    storeMarket,
    http,
    prisma,
    staff,
    superAdmin,
    geography,
    configureMarket,
    merchantWithStore,
    customer,
    courier,
    marketCashLimit,
    app,
  };
}
