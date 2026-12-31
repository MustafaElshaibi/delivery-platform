import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type Branding,
  BrandingCache,
  type BrandingFetchResult,
  fetchBranding,
  parseBranding,
  WASSEL_BRANDING,
} from '@dp/api-client';
import { describe, expect, it, vi } from 'vitest';

const custom: Branding = {
  ...WASSEL_BRANDING,
  version: 'v2',
  apps: { ...WASSEL_BRANDING.apps, admin: { ar: 'إدارة', en: 'Ops' } },
  colors: { primary: '#112233', secondary: '#445566', accent: '#778899' },
  assets: { logoLight: 'https://cdn.example/l.png', logoDark: null, favicon: null },
};

describe('bundled Wassel identity (T-BRAND-002)', () => {
  it('equals the API policy defaults, so a console without the API shows the same names', async () => {
    // Loaded by path at run time: the API source is outside this app's TypeScript project.
    const file = resolve(
      import.meta.dirname,
      '../../../api/src/modules/configuration/domain/policy-registry.ts',
    );
    const { POLICIES } = (await import(pathToFileURL(file).href)) as {
      POLICIES: Record<string, { defaultValue: Record<string, unknown> }>;
    };
    const d = POLICIES['platform.branding']!.defaultValue;
    expect(WASSEL_BRANDING.name).toEqual({ ar: d.nameAr, en: d.nameEn });
    expect(WASSEL_BRANDING.apps).toEqual({
      customer: { ar: d.nameAr, en: d.nameEn },
      courier: { ar: d.courierAppNameAr, en: d.courierAppNameEn },
      merchant: { ar: d.merchantPortalNameAr, en: d.merchantPortalNameEn },
      admin: { ar: d.adminPortalNameAr, en: d.adminPortalNameEn },
    });
    expect(WASSEL_BRANDING.colors).toEqual({
      primary: d.primaryColor,
      secondary: d.secondaryColor,
      accent: d.accentColor,
    });
    expect(WASSEL_BRANDING.description).toEqual({ ar: d.descriptionAr, en: d.descriptionEn });
    expect(WASSEL_BRANDING.defaultTheme).toBe(d.defaultTheme);
  });
});

describe('parseBranding', () => {
  it('accepts a full answer and keeps only known fields', () => {
    expect(parseBranding({ ...custom, extra: 'x' })).toEqual(custom);
  });

  it('refuses an answer without names or with a malformed colour', () => {
    expect(parseBranding({ ...custom, name: { ar: '', en: 'W' } })).toBeNull();
    expect(parseBranding({ ...custom, colors: { ...custom.colors, primary: 'red' } })).toBeNull();
    expect(parseBranding({ ...custom, apps: { admin: custom.apps.admin } })).toBeNull();
    expect(parseBranding(null)).toBeNull();
  });

  it('drops links that are not http(s), so a stored value never becomes a script URL', () => {
    const parsed = parseBranding({
      ...custom,
      links: { ...custom.links, website: 'javascript:alert(1)', terms: 'https://wassel.example/t' },
      assets: { ...custom.assets, favicon: 'data:image/png;base64,AA' },
    });
    expect(parsed?.links.website).toBeNull();
    expect(parsed?.links.terms).toBe('https://wassel.example/t');
    expect(parsed?.assets.favicon).toBeNull();
  });
});

describe('fetchBranding', () => {
  const answer = (status: number, body?: unknown, etag?: string) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: etag ? { etag } : {},
    });

  it('reads the enveloped answer, sends the ETag, and reports 304 as unchanged', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(answer(200, { data: custom }, '"v2"'))
      .mockResolvedValueOnce(answer(304));
    expect(await fetchBranding('http://api/', null, { fetch })).toEqual({
      status: 'ok',
      branding: custom,
      etag: '"v2"',
    });
    expect(fetch.mock.calls[0]![0]).toBe('http://api/api/v1/branding');
    expect(await fetchBranding('http://api', '"v2"', { fetch })).toEqual({ status: 'unchanged' });
    expect(fetch.mock.calls[1]![1]?.headers).toEqual({ 'If-None-Match': '"v2"' });
  });

  it('never throws: errors, refusals and bad bodies are failures', async () => {
    const down = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await fetchBranding('http://api', null, { fetch: down })).toEqual({ status: 'failed' });
    const err = vi.fn<typeof globalThis.fetch>().mockResolvedValue(answer(500, {}));
    expect(await fetchBranding('http://api', null, { fetch: err })).toEqual({ status: 'failed' });
    const bad = vi.fn<typeof globalThis.fetch>().mockResolvedValue(answer(200, { data: {} }));
    expect(await fetchBranding('http://api', null, { fetch: bad })).toEqual({ status: 'failed' });
  });
});

describe('BrandingCache', () => {
  function setup(results: BrandingFetchResult[]) {
    let now = 1_000_000;
    const load = vi.fn(
      async (_etag: string | null): Promise<BrandingFetchResult> =>
        results.shift() ?? { status: 'failed' },
    );
    const cache = new BrandingCache(load, { ttlMs: 60_000, now: () => now });
    return { cache, load, advance: (ms: number) => (now += ms) };
  }

  it('serves the bundled Wassel identity when the API has never answered', async () => {
    const { cache } = setup([{ status: 'failed' }]);
    expect(await cache.get()).toBe(WASSEL_BRANDING);
  });

  it('answers from memory within the interval, then revalidates with the ETag', async () => {
    const { cache, load, advance } = setup([
      { status: 'ok', branding: custom, etag: '"v2"' },
      { status: 'unchanged' },
    ]);
    expect(await cache.get()).toEqual(custom);
    advance(30_000);
    expect(await cache.get()).toEqual(custom);
    expect(load).toHaveBeenCalledTimes(1);
    advance(31_000);
    expect(await cache.get()).toEqual(custom);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith('"v2"');
  });

  it('keeps the last good copy while the API is down, and does not ask on every page', async () => {
    const { cache, load, advance } = setup([
      { status: 'ok', branding: custom, etag: '"v2"' },
      { status: 'failed' },
    ]);
    await cache.get();
    advance(61_000);
    expect(await cache.get()).toEqual(custom);
    expect(await cache.get()).toEqual(custom);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares one request between concurrent pages and survives a throwing loader', async () => {
    const load = vi.fn(async () => {
      throw new Error('boom');
    });
    const cache = new BrandingCache(load);
    const [a, b] = await Promise.all([cache.get(), cache.get()]);
    expect(a).toBe(WASSEL_BRANDING);
    expect(b).toBe(WASSEL_BRANDING);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
