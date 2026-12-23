import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { parseEnv } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { CatalogService } from '../modules/catalog/application/catalog.service.js';
import { CourierService } from '../modules/delivery/application/courier.service.js';
import { AuthService } from '../modules/identity/application/auth.service.js';
import type { Principal } from '../modules/identity/application/principal.js';
import { MembershipService } from '../modules/merchants/application/membership.service.js';
import { MerchantAdminService } from '../modules/merchants/application/merchant-admin.service.js';
import { StoreCoverageService } from '../modules/merchants/application/store-coverage.service.js';
import { StoreService } from '../modules/merchants/application/store.service.js';
import { PrismaService } from '../platform/database/prisma.service.js';

/**
 * LOAD TEST DATA, for a disposable development or staging database only (T-OPS-007):
 *
 *   pnpm --filter @dp/api build
 *   LOAD_TEST_PASSWORD='<long passphrase>' pnpm --filter @dp/api load:seed
 *
 * - Runs after `pnpm db:seed` and `admin:bootstrap`. Creates a merchant with one open branch and
 *   dishes, its owner, LOAD_CUSTOMERS customers and LOAD_COURIERS approved couriers, through the
 *   application services. The names and numbers match `load/lib/config.js`.
 * - One exception: a customer's phone is marked as verified directly, as no code can be received.
 * - The password comes from the environment and is shared by these accounts.
 * - LOAD_FIRST_CUSTOMER adds further customers for another run on the same database.
 * - Idempotent. Refuses production; staging needs SEED_ALLOW_STAGING=true. Prices are fixtures.
 */
const STORE_NAME = 'Load Test Kitchen';
const OWNER_EMAIL = 'load-owner@loadtest.example';
const LOCATION = { lat: 12.785, lng: 45.03 };
const phone = (kind: 'customer' | 'courier', index: number) =>
  `+967${kind === 'courier' ? '771' : '770'}${String(index + 1).padStart(6, '0')}`;

function count(name: string, fallback: number, min = 1): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > 100_000) {
    throw new Error(`${name} must be a whole number from ${min} to 100000`);
  }
  return value;
}

async function main(): Promise<void> {
  loadLocalEnvFile();
  const env = parseEnv(process.env);
  const allowed =
    env.NODE_ENV === 'development' ||
    env.NODE_ENV === 'test' ||
    (env.NODE_ENV === 'staging' && process.env.SEED_ALLOW_STAGING === 'true');
  if (!allowed) {
    throw new Error(`Refused: NODE_ENV=${env.NODE_ENV}. Load test data never goes to production.`);
  }
  const password = process.env.LOAD_TEST_PASSWORD;
  if (!password)
    throw new Error('Set LOAD_TEST_PASSWORD (a long passphrase for the test accounts).');
  const customers = count('LOAD_CUSTOMERS', 120);
  const first = count('LOAD_FIRST_CUSTOMER', 0, 0);
  const couriers = count('LOAD_COURIERS', 200);

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const prisma = app.get(PrismaService);
    const market = await prisma.market.findUnique({ where: { code: 'aden-yer' } });
    const city = await prisma.city.findUnique({ where: { code: 'aden' } });
    if (!market || !city || market.status !== 'ACTIVE') {
      throw new Error('The Aden market is missing or inactive: run `pnpm db:seed` first.');
    }
    const admin = await prisma.userRoleGrant.findFirst({
      where: { role: 'SUPER_ADMIN' },
      orderBy: { createdAt: 'asc' },
    });
    if (!admin) throw new Error('No super administrator: run `admin:bootstrap` first.');
    const principal: Principal = {
      userId: admin.userId,
      sessionId: '00000000-0000-0000-0000-000000000000',
      clientType: 'ADMIN_WEB',
      roles: ['SUPER_ADMIN'],
      permissions: new Set(),
      mfa: 'SATISFIED',
      recentAuth: true,
      stepUpMethod: 'totp',
      mfaVerified: true,
    };
    const ctx = { requestId: null, userAgent: 'cli/seed-load-test' };
    const actor = { principal, ctx };

    /** A verified customer account; returns its id. */
    const account = async (number: string): Promise<string> => {
      const existing = await prisma.user.findUnique({ where: { phone: number } });
      const id =
        existing?.id ??
        (
          await app
            .get(AuthService)
            .registerCustomer({ phone: number, password, displayName: 'Load test' }, ctx)
        ).userId;
      await prisma.user.updateMany({
        where: { id, phoneVerifiedAt: null },
        data: { phoneVerifiedAt: new Date() },
      });
      return id;
    };

    const merchants = app.get(MerchantAdminService);
    const stores = app.get(StoreService);
    const catalog = app.get(CatalogService);

    const merchantId =
      (await prisma.merchant.findFirst({ where: { name: STORE_NAME, marketId: market.id } }))?.id ??
      (await merchants.create({ name: STORE_NAME, marketId: market.id }, actor)).id;
    await merchants
      .setStatus(merchantId, 'ACTIVE', 'Load test merchant', actor)
      .catch(async (error: unknown) => {
        // A second run: it is active already.
        const merchant = await prisma.merchant.findUniqueOrThrow({ where: { id: merchantId } });
        if (merchant.status !== 'ACTIVE') throw error;
      });
    let store = await prisma.store.findFirst({ where: { merchantId }, select: { id: true } });
    if (!store) {
      store = await stores.create(
        merchantId,
        {
          name: STORE_NAME,
          kind: 'RESTAURANT',
          cityId: city.id,
          addressText: 'Load test branch',
          location: LOCATION,
          deliveryMode: 'PLATFORM_ONLY',
          prepTimeMinutes: 15,
        },
        actor,
      );
      await stores.replaceHours(
        store.id,
        Array.from({ length: 7 }, (_, day) => ({
          dayOfWeek: day,
          opens: '00:00',
          closes: '24:00',
        })),
        actor,
      );
      await app
        .get(StoreCoverageService)
        .set(store.id, { mode: 'CITY_WIDE', reason: 'Load test branch' }, actor);
      await stores.setMerchantStatus(store.id, 'ACTIVE', actor);
      const category = await catalog.createCategory(store.id, { name: 'Load test' }, actor);
      for (let i = 1; i <= 20; i += 1) {
        await catalog.createProduct(
          store.id,
          { categoryId: category.id, name: `Load dish ${i}`, priceMinor: '100000' },
          actor,
        );
      }
    }

    if (!(await prisma.user.findUnique({ where: { email: OWNER_EMAIL } }))) {
      const members = app.get(MembershipService);
      const invitation = await members.invite(
        merchantId,
        // A manager, not an owner: owners need a second factor (D-061a), which load/main.js
        // cannot answer, and a manager works the orders the same way.
        { email: OWNER_EMAIL, role: 'MANAGER', allBranches: true },
        { ...actor, asPlatformStaff: true },
      );
      await members.acceptWithNewAccount(
        { token: invitation.token, password, displayName: 'Load test manager' },
        ctx,
      );
    }

    for (let i = first; i < first + customers; i += 1) await account(phone('customer', i));

    const courierService = app.get(CourierService);
    for (let i = 0; i < couriers; i += 1) {
      const userId = await account(phone('courier', i));
      const profile = await prisma.courierProfile.findUnique({ where: { userId } });
      if (profile?.status === 'APPROVED') continue;
      if (!profile) {
        await courierService.apply(userId, { cityId: city.id, vehicleType: 'MOTORCYCLE' }, ctx);
      }
      await courierService.decide(userId, 'approve', 'Load test courier', actor);
    }

    process.stdout.write(
      `[load] Ready: ${STORE_NAME}, its owner, ${customers} customers and ${couriers} couriers. ` +
        `LOAD_MARKET_ID=${market.id}\n`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`[load] Failed: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
