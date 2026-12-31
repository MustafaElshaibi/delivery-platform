import type { components } from './schema.js';

/** Public platform identity, as `GET /api/v1/branding` returns it (T-BRAND-001). */
export type Branding = components['schemas']['BrandingDto'];

/** Which product a page belongs to; selects the app name shown in titles and headers. */
export type BrandingApp = keyof Branding['apps'];

/**
 * Bundled Wassel identity (T-BRAND-002): what a console shows when the API has never answered.
 * Mirrors the `platform.branding` policy defaults in the API (policy-registry.ts); a test keeps
 * the two equal. `version` marks it as the fallback.
 */
export const WASSEL_BRANDING: Branding = {
  version: 'fallback',
  name: { ar: 'وصّل', en: 'Wassel' },
  apps: {
    customer: { ar: 'وصّل', en: 'Wassel' },
    courier: { ar: 'مندوب وصّل', en: 'Wassel Courier' },
    merchant: { ar: 'وصّل للتجار', en: 'Wassel Merchant' },
    admin: { ar: 'إدارة وصّل', en: 'Wassel Admin' },
  },
  description: {
    ar: 'اطلب من المطاعم والبقالات والصيدليات والمتاجر القريبة منك، ويصلك طلبك إلى بابك.',
    en: 'Order from restaurants, groceries, pharmacies and shops near you, delivered to your door.',
  },
  colors: { primary: '#D13B00', secondary: '#411517', accent: '#FFC629' },
  defaultTheme: 'light',
  assets: { logoLight: null, logoDark: null, favicon: null },
  support: { phone: null, email: null },
  links: {
    website: null,
    terms: null,
    privacy: null,
    facebook: null,
    instagram: null,
    x: null,
  },
  companyLegalName: null,
};

/** What a platform started with before the design system: nobody chose it, so it counts as unset. */
const STARTING_COLOURS: Branding['colors'] = {
  primary: '#0F766E',
  secondary: '#0F172A',
  accent: '#F59E0B',
};

/** Whether a colour is Wassel's own and not one that was chosen in the dashboard. */
export function isWasselColour(which: keyof Branding['colors'], hex: string): boolean {
  return [WASSEL_BRANDING, { colors: STARTING_COLOURS }].some(
    (b) => b.colors[which].toLowerCase() === hex.toLowerCase(),
  );
}

const HEX = /^#[0-9a-fA-F]{6}$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function text(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max;
}

function localized(v: unknown): v is { ar: string; en: string } {
  return isObject(v) && text(v.ar, 120) && text(v.en, 120);
}

/** A link a page may render: http(s) only, so a stored value can never become `javascript:`. */
function link(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function nullableText(v: unknown, max: number): string | null {
  return text(v, max) ? v : null;
}

/**
 * Checks an API answer before a console uses it. Names and colours are required (else the whole
 * answer is refused and the last good copy stays); optional fields that are malformed become
 * null rather than reaching the page.
 */
export function parseBranding(raw: unknown): Branding | null {
  if (!isObject(raw)) return null;
  const { name, apps, colors } = raw;
  if (!text(raw.version, 64) || !localized(name) || !isObject(apps) || !isObject(colors)) {
    return null;
  }
  const appNames = ['customer', 'courier', 'merchant', 'admin'] as const;
  if (!appNames.every((a) => localized(apps[a]))) return null;
  if (
    ![colors.primary, colors.secondary, colors.accent].every(
      (c) => typeof c === 'string' && HEX.test(c),
    )
  ) {
    return null;
  }
  const description = isObject(raw.description) ? raw.description : {};
  const assets = isObject(raw.assets) ? raw.assets : {};
  const support = isObject(raw.support) ? raw.support : {};
  const links = isObject(raw.links) ? raw.links : {};
  const theme = raw.defaultTheme;
  const pick = (o: { ar: string; en: string }) => ({ ar: o.ar, en: o.en });
  const a = apps as Record<(typeof appNames)[number], { ar: string; en: string }>;
  return {
    version: raw.version,
    name: pick(name),
    apps: {
      customer: pick(a.customer),
      courier: pick(a.courier),
      merchant: pick(a.merchant),
      admin: pick(a.admin),
    },
    description: {
      ar: nullableText(description.ar, 300),
      en: nullableText(description.en, 300),
    },
    colors: {
      primary: colors.primary as string,
      secondary: colors.secondary as string,
      accent: colors.accent as string,
    },
    defaultTheme: theme === 'dark' || theme === 'system' ? theme : 'light',
    assets: {
      logoLight: link(assets.logoLight),
      logoDark: link(assets.logoDark),
      favicon: link(assets.favicon),
    },
    support: {
      phone: nullableText(support.phone, 20),
      email: nullableText(support.email, 254),
    },
    links: {
      website: link(links.website),
      terms: link(links.terms),
      privacy: link(links.privacy),
      facebook: link(links.facebook),
      instagram: link(links.instagram),
      x: link(links.x),
    },
    companyLegalName: nullableText(raw.companyLegalName, 200),
  };
}

/** One answer from the branding endpoint: new content, unchanged (304), or nothing usable. */
export type BrandingFetchResult =
  | { status: 'ok'; branding: Branding; etag: string | null }
  | { status: 'unchanged' }
  | { status: 'failed' };

/** Reads `GET /api/v1/branding` with the last ETag; never throws. */
export async function fetchBranding(
  baseUrl: string,
  etag: string | null,
  options: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): Promise<BrandingFetchResult> {
  const doFetch = options.fetch ?? globalThis.fetch;
  try {
    const res = await doFetch(`${baseUrl.replace(/\/+$/, '')}/api/v1/branding`, {
      headers: etag ? { 'If-None-Match': etag } : {},
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
    });
    if (res.status === 304) return { status: 'unchanged' };
    if (!res.ok) return { status: 'failed' };
    const body: unknown = await res.json();
    const branding = parseBranding(isObject(body) ? body.data : undefined);
    return branding
      ? { status: 'ok', branding, etag: res.headers.get('etag') }
      : { status: 'failed' };
  } catch {
    return { status: 'failed' };
  }
}

/**
 * Server-side cache for a console (T-BRAND-002). Answers from memory for `ttlMs`, then asks the
 * API again with the ETag. When the API is down or answers badly it keeps the last good copy,
 * and before any good answer it serves the bundled Wassel identity: a page never fails or waits
 * long because of branding. Concurrent callers share one request.
 */
export class BrandingCache {
  private current: Branding = WASSEL_BRANDING;
  private etag: string | null = null;
  private checkedAt = Number.NEGATIVE_INFINITY;
  private inFlight: Promise<Branding> | null = null;

  constructor(
    private readonly load: (etag: string | null) => Promise<BrandingFetchResult>,
    private readonly options: { ttlMs?: number; now?: () => number } = {},
  ) {}

  get(): Promise<Branding> {
    const now = (this.options.now ?? Date.now)();
    if (now - this.checkedAt < (this.options.ttlMs ?? 60_000)) {
      return Promise.resolve(this.current);
    }
    this.inFlight ??= this.refresh(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async refresh(now: number): Promise<Branding> {
    const result = await this.load(this.etag).catch((): BrandingFetchResult => ({
      status: 'failed',
    }));
    // A failure also waits a full interval, so a down API is not asked on every page.
    this.checkedAt = now;
    if (result.status === 'ok') {
      this.current = result.branding;
      this.etag = result.etag;
    }
    return this.current;
  }
}

/** The name for a product in a language, e.g. `appName(b, 'admin', 'ar')`. */
export function appName(branding: Branding, app: BrandingApp, locale: 'ar' | 'en'): string {
  return branding.apps[app][locale];
}
