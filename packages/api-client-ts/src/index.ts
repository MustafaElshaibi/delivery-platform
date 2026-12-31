import createClient, { type Middleware } from 'openapi-fetch';
import type { components, paths } from './schema.js';

export type { components, paths };

/** Standard error envelope returned by every failing endpoint (ADR-0004). */
export type ApiErrorEnvelope = components['schemas']['ErrorEnvelopeDto'];

export interface ApiClientOptions {
  /** e.g. https://api.example.com (without /api/v1) */
  baseUrl: string;
  /**
   * Returns the current access token, or undefined when signed out. Web apps call the API from
   * the TanStack Start server (BFF), so tokens never reach browser JavaScript.
   */
  getAccessToken?: () => string | undefined | Promise<string | undefined>;
  fetch?: typeof globalThis.fetch;
  /**
   * The browser's address chain as the reverse proxy reported it to the BFF (X-Forwarded-For),
   * passed on so the API rate-limits and audits the real client, not the BFF.
   */
  forwardedFor?: () => string | undefined;
}

/**
 * Typed client generated from the OpenAPI contract. Paths, bodies and responses are checked at
 * compile time; business rules stay on the server (no client-side pricing or state logic).
 */
export function createApiClient(options: ApiClientOptions) {
  const client = createClient<paths>({ baseUrl: options.baseUrl, fetch: options.fetch });
  const auth: Middleware = {
    async onRequest({ request }) {
      const token = await options.getAccessToken?.();
      if (token) request.headers.set('Authorization', `Bearer ${token}`);
      const forwarded = options.forwardedFor?.();
      if (forwarded) request.headers.set('X-Forwarded-For', forwarded);
      if (!request.headers.has('x-request-id')) {
        request.headers.set('x-request-id', crypto.randomUUID());
      }
      return request;
    },
  };
  client.use(auth);
  return client;
}

export type ApiClient = ReturnType<typeof createApiClient>;

export {
  appName,
  type Branding,
  type BrandingApp,
  BrandingCache,
  type BrandingFetchResult,
  fetchBranding,
  isWasselColour,
  parseBranding,
  WASSEL_BRANDING,
} from './branding.js';
