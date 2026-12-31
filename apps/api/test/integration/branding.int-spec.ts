import type { INestApplication } from '@nestjs/common';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/** A real 1×1 PNG: images are parsed and cleaned at completion (T-CATALOG-003). */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const PDF = new TextEncoder().encode('%PDF-1.7\n%%EOF\n');

/**
 * T-BRAND-001: Wassel branding as a policy (ADR-0012), managed with branding.manage, served
 * publicly with only its own fields, logos as public file URLs.
 */
describe('Platform branding (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let admin: Auth;
  let ops: Auth;
  const http = () => world.http();
  const PATH = '/api/v1/admin/policies/platform.branding/scopes';

  async function current(scope: string, subjectId?: string) {
    const q = subjectId ? `?subjectId=${subjectId}` : '';
    return (await http().get(`${PATH}/${scope}${q}`).set(admin).expect(200)).body.data as {
      revision: number;
      effective: Record<string, unknown>;
    };
  }

  async function setBranding(
    auth: Auth,
    scope: 'PLATFORM' | 'MARKET',
    value: Record<string, unknown> | null,
    subjectId?: string,
  ) {
    const q = subjectId ? `?subjectId=${subjectId}` : '';
    const { revision } = await current(scope, subjectId);
    return http()
      .put(`${PATH}/${scope}${q}`)
      .set(auth)
      .send({ value, reason: 'Branding test', expectedRevision: revision });
  }

  async function uploadLogo(
    auth: Auth,
    purpose = 'BRANDING_ASSET',
    bytes = PNG,
    type = 'image/png',
  ) {
    const t = (
      await http()
        .post('/api/v1/files/uploads')
        .set(auth)
        .send({ purpose, contentType: type, sizeBytes: bytes.byteLength })
        .expect(201)
    ).body.data;
    expect(
      (await fetch(t.uploadUrl, { method: 'PUT', body: bytes, headers: t.headers })).status,
    ).toBe(200);
    await http()
      .post(`/api/v1/files/${t.fileId as string}/complete`)
      .set(auth)
      .send({})
      .expect(200);
    return t.fileId as string;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    await setupStorage(app.get<AppEnv>(APP_ENV));
    world = marketplace(app);
    admin = await world.superAdmin();
    ops = await world.staff('OPS_ADMIN');
    // Start from the default (an earlier run may have left a platform override).
    expect((await setBranding(admin, 'PLATFORM', null)).status).toBe(200);
  });

  afterAll(async () => {
    await setBranding(admin, 'PLATFORM', null);
    await app.close();
  });

  it('anyone gets the Wassel defaults, with a version and an ETag for caching', async () => {
    const res = await http().get('/api/v1/branding').expect(200);
    expect(res.body.data).toMatchObject({
      name: { ar: 'وصّل', en: 'Wassel' },
      apps: {
        customer: { ar: 'وصّل', en: 'Wassel' },
        courier: { ar: 'مندوب وصّل', en: 'Wassel Courier' },
        merchant: { en: 'Wassel Merchant' },
        admin: { en: 'Wassel Admin' },
      },
      assets: { logoLight: null, logoDark: null, favicon: null },
      defaultTheme: 'light',
    });
    expect(res.headers.etag).toBe(`"${res.body.data.version as string}"`);
    expect(res.headers['cache-control']).toContain('max-age=60');
    await http()
      .get('/api/v1/branding')
      .set('If-None-Match', res.headers.etag as string)
      .expect(304);
    // Only the public shape: no file ids, revisions, reasons or authors.
    expect(Object.keys(res.body.data).sort()).toEqual([
      'apps',
      'assets',
      'colors',
      'companyLegalName',
      'defaultTheme',
      'description',
      'links',
      'name',
      'support',
      'version',
    ]);
    expect(JSON.stringify(res.body.data)).not.toMatch(/FileId|reason|revision|createdBy/);
  });

  it('a super administrator sets branding with an uploaded logo; the public view follows', async () => {
    const before = (await http().get('/api/v1/branding').expect(200)).body.data.version as string;
    const logo = await uploadLogo(admin);
    const value = {
      ...(await current('PLATFORM')).effective,
      primaryColor: '#123456',
      logoLightFileId: logo,
      supportEmail: 'help@example.com',
      termsUrl: 'https://example.com/terms',
    };
    expect((await setBranding(admin, 'PLATFORM', value)).status).toBe(200);
    const res = await http().get('/api/v1/branding').expect(200);
    expect(res.body.data.version).not.toBe(before);
    expect(res.body.data.colors.primary).toBe('#123456');
    expect(res.body.data.links.terms).toBe('https://example.com/terms');
    const logoRes = await fetch(res.body.data.assets.logoLight as string);
    expect(logoRes.status).toBe(200);
    expect(new Uint8Array(await logoRes.arrayBuffer())).toEqual(PNG);
    // Revisions and audit come from the policy system (ADR-0012).
    expect(
      await prisma.auditLog.count({
        where: {
          action: 'policy.changed',
          metadata: { path: ['key'], equals: 'platform.branding' },
        },
      }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('only branding.manage may change it; values and files are checked', async () => {
    const base = (await current('PLATFORM')).effective;
    expect((await setBranding(ops, 'PLATFORM', base)).status).toBe(403);
    for (const [field, bad] of [
      ['primaryColor', 'red'],
      ['termsUrl', 'http://example.com/terms'],
      ['supportPhone', '777123456'],
      ['nameEn', ''],
    ] as const) {
      const res = await setBranding(admin, 'PLATFORM', { ...base, [field]: bad });
      expect([res.status, res.body.error.code]).toEqual([400, 'POLICY_VALUE_INVALID']);
    }
    // A private courier document, or an unknown id, cannot be used as a logo.
    const ops2 = await world.staff('OPS_ADMIN');
    const geo = await world.geography(ops2);
    const courier = await world.courier(ops2, geo.cityId);
    const doc = await uploadLogo(courier.auth, 'COURIER_DOCUMENT', PDF, 'application/pdf');
    for (const id of [doc, '0190f0e2-1111-7000-8000-000000000001']) {
      const res = await setBranding(admin, 'PLATFORM', { ...base, logoDarkFileId: id });
      expect([res.status, res.body.error.code]).toEqual([400, 'POLICY_FILE_INVALID']);
    }
  });

  it('a market can have its own branding text; others keep the platform branding', async () => {
    const ops3 = await world.staff('OPS_ADMIN');
    const geo = await world.geography(ops3);
    const base = (await current('PLATFORM')).effective;
    expect(
      (
        await setBranding(
          admin,
          'MARKET',
          { ...base, descriptionEn: 'Deliveries in Aden' },
          geo.marketId,
        )
      ).status,
    ).toBe(200);
    try {
      const local = (await http().get(`/api/v1/branding?marketId=${geo.marketId}`).expect(200)).body
        .data;
      expect(local.description.en).toBe('Deliveries in Aden');
      const platform = (await http().get('/api/v1/branding').expect(200)).body.data;
      expect(platform.description.en).toMatch(/^Order from/);
    } finally {
      await setBranding(admin, 'MARKET', null, geo.marketId);
    }
  });

  it('a deleted logo disappears from the public branding instead of breaking it', async () => {
    const logo = await uploadLogo(admin);
    const base = (await current('PLATFORM')).effective;
    expect((await setBranding(admin, 'PLATFORM', { ...base, faviconFileId: logo })).status).toBe(
      200,
    );
    expect(
      (await http().get('/api/v1/branding').expect(200)).body.data.assets.favicon,
    ).not.toBeNull();
    await http().delete(`/api/v1/files/${logo}`).set(admin).expect(200);
    expect((await http().get('/api/v1/branding').expect(200)).body.data.assets.favicon).toBeNull();
  });
});
