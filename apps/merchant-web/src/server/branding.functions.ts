import { BrandingCache, fetchBranding } from '@dp/api-client';
import { createServerFn } from '@tanstack/react-start';
import { bffConfig } from './config';

let cache: BrandingCache | undefined;

/**
 * Public platform identity for this console (T-BRAND-002): names, colours, logos. Cached on the
 * server for a minute and revalidated with the API's ETag; when the API is unreachable the last
 * good copy, or the bundled Wassel identity, is used, so no page fails because of branding.
 */
export const getBranding = createServerFn({ method: 'GET' }).handler(() => {
  cache ??= new BrandingCache((etag) => fetchBranding(bffConfig().API_BASE_URL, etag));
  return cache.get();
});
