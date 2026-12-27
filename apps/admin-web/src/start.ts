import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start';
import { setResponseHeader } from '@tanstack/react-start/server';
import { contentSecurityPolicy, newNonce, PDF_POLICY } from './lib/csp';
import { REPORT_FILE_PATH } from './lib/reports';

/**
 * CSRF defence for every state-changing request (server functions use POST): the request must
 * come from this exact origin (Sec-Fetch-Site: same-origin, or a matching Origin/Referer).
 * Together with the SameSite=Strict, HttpOnly session cookie this blocks cross-site requests
 * — including from sibling subdomains, which SameSite alone does not.
 */
const csrf = createCsrfMiddleware({
  filter: ({ request }) => request.method !== 'GET' && request.method !== 'HEAD',
});

/** Baseline security headers for every response. */
const securityHeaders = createMiddleware().server(async ({ next, request }) => {
  // router.tsx puts the same nonce on every script of the page.
  const nonce = newNonce();
  const result = await next({ context: { nonce } });
  setResponseHeader('X-Frame-Options', 'DENY');
  setResponseHeader(
    'Content-Security-Policy',
    new URL(request.url).pathname === REPORT_FILE_PATH
      ? PDF_POLICY
      : contentSecurityPolicy(nonce, import.meta.env.DEV),
  );
  // Pages and server function results carry signed-in data; assets are served before this.
  setResponseHeader('Cache-Control', 'no-store');
  setResponseHeader('X-Content-Type-Options', 'nosniff');
  setResponseHeader('Referrer-Policy', 'same-origin');
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [csrf, securityHeaders],
}));
