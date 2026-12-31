import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

interface Choice {
  id: string;
  name: string;
  nameAr: string | null;
  detail: string | null;
  status: string | null;
}

/** What staff choose from (T-WEB-019), and the report design (T-SETTLEMENT-010). */
describe('Lists to choose from and the report design (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let finance: Auth;
  let support: Auth;
  let admin: Auth;
  let geo: Awaited<ReturnType<ReturnType<typeof marketplace>['geography']>>;

  const get = (path: string, query: Record<string, string> = {}, auth: Auth = finance) =>
    world.http().get(`/api/v1/admin/${path}`).query(query).set(auth);
  const page = async (kind: string, query: Record<string, string> = {}, auth?: Auth) =>
    (await get(`choices/${kind}`, query, auth).expect(200)).body.data as {
      items: Choice[];
      nextCursor: string | null;
    };
  /** Every line of a list, page by page, as the picker reads it. */
  async function all(kind: string, query: Record<string, string>) {
    const items: Choice[] = [];
    let cursor: string | null = null;
    do {
      const next: Awaited<ReturnType<typeof page>> = await page(kind, {
        ...query,
        ...(cursor ? { cursor } : {}),
      });
      items.push(...next.items);
      cursor = next.nextCursor;
    } while (cursor);
    return items;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    support = await world.staff('SUPPORT');
    admin = await world.staff('SUPER_ADMIN');
    geo = await world.geography(ops);
  });
  afterAll(async () => {
    await app.close();
  });

  it('lists every merchant of a market without a search, once each, across pages', async () => {
    const names = Array.from({ length: 120 }, (_, i) => `List ${String(i).padStart(3, '0')}`);
    await prisma.merchant.createMany({
      data: names.map((name) => ({ name, marketId: geo.marketId })),
    });
    const found = await all('merchants', { marketId: geo.marketId });
    expect(found.map((m) => m.name)).toEqual(names);
    expect(new Set(found.map((m) => m.id)).size).toBe(120);
    const one = found[70]!;
    expect((await page('merchants', { id: one.id })).items).toEqual([one]);
    expect((await page('merchants', { id: randomUUID() })).items).toEqual([]);
    const typed = await page('merchants', { marketId: geo.marketId, q: '07' });
    expect(typed.items.map((m) => m.name)).toEqual(names.filter((n) => n.includes('07')));
  });

  it('finds an Arabic name however its letters are written', async () => {
    const merchant = await prisma.merchant.create({
      data: { name: `Ahmad ${randomUUID()}`, nameAr: 'مطاعم أحمد الشهيرة', marketId: geo.marketId },
    });
    for (const q of ['احمد', 'أحمد', 'الشهيره']) {
      const { items } = await page('merchants', { marketId: geo.marketId, q });
      expect(items.map((m) => m.id)).toContain(merchant.id);
    }
  });

  it('keeps to the merchant asked for, and names a branch by its merchant', async () => {
    const shop = await world.merchantWithStore(ops, geo);
    const other = await world.merchantWithStore(ops, geo);
    const { items } = await page('stores', { merchantId: shop.merchantId });
    expect(items.map((s) => s.id)).toEqual([shop.storeId]);
    expect(items[0]!.detail).toBeTruthy();
    const market = await all('stores', { marketId: geo.marketId });
    expect(market.map((s) => s.id)).toEqual(expect.arrayContaining([shop.storeId, other.storeId]));
  });

  it('lists the cities of a market by either name', async () => {
    const city = await prisma.city.findUniqueOrThrow({ where: { id: geo.cityId } });
    const other = await world.geography(ops);
    const { items, nextCursor } = await page('cities', { marketId: geo.marketId });
    expect(items).toMatchObject([{ id: city.id, name: city.nameEn, nameAr: city.nameAr }]);
    expect(nextCursor).toBeNull();
    for (const q of [city.nameAr, city.nameEn.toUpperCase()]) {
      expect((await page('cities', { marketId: geo.marketId, q })).items).toHaveLength(1);
    }
    expect((await page('cities', { marketId: geo.marketId, q: 'zzz' })).items).toEqual([]);
    expect((await page('cities', { id: other.cityId })).items.map((c) => c.id)).toEqual([
      other.cityId,
    ]);
  });

  it('couriers carry no contact details; accounts carry masked ones', async () => {
    const courier = await world.courier(ops, geo.cityId);
    const id = (await prisma.courierProfile.findFirstOrThrow({ orderBy: { createdAt: 'desc' } }))
      .userId;
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect(courier).toBeTruthy();
    const couriers = await page('couriers', { id });
    expect(couriers.items).toHaveLength(1);
    expect(JSON.stringify(couriers)).not.toContain(user.phone!.slice(-4));
    const accounts = await page('accounts', { id });
    expect(accounts.items[0]!.detail).toMatch(/\*+\d{4}$/);
    expect(JSON.stringify(accounts)).not.toContain(user.phone!);
  });

  it('gives each list only to roles that may see it', async () => {
    const customer = await world.customer();
    for (const kind of ['merchants', 'cities', 'stores', 'couriers', 'accounts', 'deliveries']) {
      await get(`choices/${kind}`, {}, customer.auth).expect(403);
      await get(`choices/${kind}`, {}, support).expect(200);
    }
    await get('choices/ledger-accounts', { marketId: geo.marketId }, support).expect(403);
    await get('choices/merchants', { extra: '1' }).expect(400);
  });

  it('offers the words of the audit log and the kinds of failed jobs', async () => {
    // Written by this suite's own setup, so the test does not depend on what ran before it.
    const written = await prisma.auditLog.findFirstOrThrow({
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    });
    const terms = (await get('audit-logs/terms').expect(200)).body.data as {
      actions: string[];
      resourceTypes: string[];
    };
    expect(terms.actions).toContain(written.action);
    expect(terms.actions).toEqual([...terms.actions].sort());
    expect(terms.resourceTypes).toContain(written.resourceType);
    await get('audit-logs/terms', {}, support).expect(403);
    const types = (await get('failed-jobs/event-types', {}, ops).expect(200)).body.data;
    expect(Array.isArray(types)).toBe(true);
    await get('failed-jobs/event-types').expect(403);
  });

  it('the report design: a sample first, then saved, and every report prints it', async () => {
    const policies = ordering(world);
    const path = 'policies/platform.report_design/scopes/PLATFORM';
    const current = (await get(path, {}, admin).expect(200)).body.data as {
      override: Record<string, unknown> | null;
      inherited: { value: Record<string, unknown> };
    };
    const base = current.override ?? current.inherited.value;
    const design = {
      ...base,
      companyNameEn: 'Test Company Ltd',
      footerTextEn: 'Kept for ten years',
      reports: { 'cash-reconciliation': { titleEn: 'Cash of the day' } },
    };
    const sample = (body: object, auth: Auth = admin) =>
      world.http().post('/api/v1/admin/report-design/sample').set(auth).send(body);
    const shown = await sample({ report: 'movements', language: 'en', design }).expect(200);
    expect(shown.body.data.design.companyName).toBe('Test Company Ltd');
    await sample({ report: 'movements', language: 'en', design }, ops).expect(403);
    await sample({
      report: 'movements',
      language: 'en',
      design: { ...design, accentColor: 'red' },
    }).expect(400);

    const report = async () =>
      (
        await get('cash-reconciliation/document', {
          marketId: geo.marketId,
          language: 'en',
        }).expect(200)
      ).body.data;
    // The sample saved nothing.
    expect((await report()).design.companyName).not.toBe('Test Company Ltd');
    await policies.setPolicy(admin, 'platform.report_design', 'PLATFORM', null, design);
    try {
      const printed = await report();
      expect(printed.design).toMatchObject({
        companyName: 'Test Company Ltd',
        footerText: 'Kept for ten years',
      });
      expect(printed.content.title).toBe('Cash of the day');
      // Wassel's own logo while none was uploaded; no logo when the owner wants none.
      await policies.setPolicy(admin, 'platform.branding', 'PLATFORM', null, null);
      const logo = async (logoSource: string) =>
        (
          await sample({
            report: 'movements',
            language: 'ar',
            design: { ...design, logoSource },
          }).expect(200)
        ).body.data.design.logoUrl as string | null;
      expect(await logo('BRAND')).toMatch(/^data:image\/png;base64,/);
      expect(await logo('NONE')).toBeNull();
      const word = await get('cash-reconciliation/document/file', {
        marketId: geo.marketId,
        language: 'en',
        format: 'docx',
      })
        .buffer(true)
        .parse((res, done) => {
          const parts: Buffer[] = [];
          res.on('data', (part: Buffer) => parts.push(part));
          res.on('end', () => done(null, Buffer.concat(parts)));
        })
        .expect(200);
      expect((word.body as Buffer).toString('latin1')).toMatch(/word\/media\/[^/]+\.png/);
    } finally {
      await policies.setPolicy(admin, 'platform.report_design', 'PLATFORM', null, current.override);
    }
  });
});
