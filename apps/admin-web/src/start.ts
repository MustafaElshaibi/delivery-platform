import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start';
import { setResponseHeader } from '@tanstack/react-start/server';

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
const securityHeaders = createMiddleware().server(async ({ next }) => {
  const result = await next();
  setResponseHeader('X-Frame-Options', 'DENY');
  setResponseHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'");
  setResponseHeader('X-Content-Type-Options', 'nosniff');
  setResponseHeader('Referrer-Policy', 'same-origin');
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [csrf, securityHeaders],
}));
