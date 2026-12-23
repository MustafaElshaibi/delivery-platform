import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { parseEnv } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import type { Principal } from '../modules/identity/application/principal.js';
import { CatalogService } from '../modules/catalog/application/catalog.service.js';
import { MerchantAdminService } from '../modules/merchants/application/merchant-admin.service.js';
import { StoreService } from '../modules/merchants/application/store.service.js';
import { StoreCoverageService } from '../modules/merchants/application/store-coverage.service.js';
import { PrismaService } from '../platform/database/prisma.service.js';

/**
 * DEVELOPMENT ONLY. A demo restaurant in the Aden development market, so the customer app has
 * something to browse and order from on a phone (T-MOBILE-003):
 *
 *   pnpm --filter @dp/api build && pnpm --filter @dp/api demo:store
 *
 * - Runs after `pnpm db:seed` (the Aden market, city and zone) and needs a super administrator
 *   (`admin:bootstrap`). Every change goes through the application services, so the real rules
 *   and audit apply; the audit entries name that administrator, with metadata saying it was
 *   this command.
 * - Creates a merchant and one PLATFORM_ONLY branch open all day, with a few dishes. Prices are
 *   fixtures for trying the app, never commercial values. No accounts are created.
 * - Idempotent: does nothing when the demo merchant already exists. Refuses production; staging
 *   needs SEED_ALLOW_STAGING=true.
 */
const DEMO = {
  merchant: 'Aden Demo Kitchen (dev)',
  merchantAr: 'مطبخ عدن التجريبي',
  addressText: 'Crater, Aden (development demo)',
  // Inside the seed's Crater-Khormaksar-Al-Mualla development zone.
  location: { lat: 12.785, lng: 45.03 },
};

async function main(): Promise<void> {
  loadLocalEnvFile();
  const env = parseEnv(process.env);
  const allowed =
    env.NODE_ENV === 'development' ||
    env.NODE_ENV === 'test' ||
    (env.NODE_ENV === 'staging' && process.env.SEED_ALLOW_STAGING === 'true');
  if (!allowed) {
    throw new Error(`Refused: NODE_ENV=${env.NODE_ENV}. The demo store is development data only.`);
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const prisma = app.get(PrismaService);
    const market = await prisma.market.findUnique({ where: { code: 'aden-yer' } });
    const city = await prisma.city.findUnique({ where: { code: 'aden' } });
    if (!market || !city || market.status !== 'ACTIVE') {
      throw new Error('The Aden market is missing or inactive: run `pnpm db:seed` first.');
    }
    const existing = await prisma.merchant.findFirst({
      where: { name: DEMO.merchant, marketId: market.id },
    });
    if (existing) {
      process.stdout.write(`[demo] ${DEMO.merchant} already exists; nothing to add.\n`);
      return;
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
    const actor = { principal, ctx: { requestId: null, userAgent: 'cli/seed-demo-store' } };

    const merchants = app.get(MerchantAdminService);
    const stores = app.get(StoreService);
    const catalog = app.get(CatalogService);

    const merchant = await merchants.create(
      { name: DEMO.merchant, nameAr: DEMO.merchantAr, marketId: market.id },
      actor,
    );
    await merchants.setStatus(merchant.id, 'ACTIVE', 'Development demo merchant', actor);
    const store = await stores.create(
      merchant.id,
      {
        name: DEMO.merchant,
        nameAr: DEMO.merchantAr,
        kind: 'RESTAURANT',
        cityId: city.id,
        addressText: DEMO.addressText,
        location: DEMO.location,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 20,
      },
      actor,
    );
    await stores.replaceHours(
      store.id,
      Array.from({ length: 7 }, (_, day) => ({ dayOfWeek: day, opens: '00:00', closes: '24:00' })),
      actor,
    );
    // Coverage is explicit (T-GEO-008): the demo branch serves the whole development city.
    await app
      .get(StoreCoverageService)
      .set(
        store.id,
        { mode: 'CITY_WIDE', reason: 'Development demo branch serves its city' },
        actor,
      );
    await stores.setMerchantStatus(store.id, 'ACTIVE', actor);

    const mains = await catalog.createCategory(
      store.id,
      { name: 'Mains', nameAr: 'الأطباق الرئيسية' },
      actor,
    );
    const drinks = await catalog.createCategory(
      store.id,
      { name: 'Drinks', nameAr: 'المشروبات', sortOrder: 1 },
      actor,
    );
    // Fixture prices in YER minor units, for trying the app only.
    await catalog.createProduct(
      store.id,
      {
        categoryId: mains.id,
        name: 'Zurbian',
        nameAr: 'زربيان',
        description: 'Spiced rice with lamb',
        priceMinor: '250000',
        optionGroups: [
          {
            name: 'Spice',
            nameAr: 'الحرارة',
            minSelect: 1,
            maxSelect: 1,
            options: [
              { name: 'Mild', nameAr: 'خفيف' },
              { name: 'Spicy', nameAr: 'حار' },
            ],
          },
        ],
      },
      actor,
    );
    await catalog.createProduct(
      store.id,
      {
        categoryId: mains.id,
        name: 'Mandi',
        nameAr: 'مندي',
        description: 'Slow-cooked chicken with rice',
        priceMinor: '200000',
        variants: [
          { name: 'Half', nameAr: 'نص', priceMinor: '200000' },
          { name: 'Whole', nameAr: 'كامل', priceMinor: '380000' },
        ],
      },
      actor,
    );
    await catalog.createProduct(
      store.id,
      { categoryId: drinks.id, name: 'Adeni tea', nameAr: 'شاي عدني', priceMinor: '30000' },
      actor,
    );

    process.stdout.write(
      `[demo] Created ${DEMO.merchant}: one open PLATFORM_ONLY branch in Aden with 3 dishes.\n`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`[demo] Failed: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
