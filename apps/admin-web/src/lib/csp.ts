/**
 * The policy of one page response. Only scripts carrying this request's nonce, or served by the
 * console itself, run; there is no 'unsafe-inline'. connect-src and img-src are not set: uploads,
 * images and signed links go to the storage origin, which the console is not configured with.
 */
export function contentSecurityPolicy(nonce: string, dev: boolean): string {
  // React's development build needs eval for its stack traces; the production build does not.
  const scripts = ["'self'", `'nonce-${nonce}'`, ...(dev ? ["'unsafe-eval'"] : [])];
  return [
    `script-src ${scripts.join(' ')}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ');
}

/**
 * A report opened to be printed. Browsers show a PDF through their own viewer, which counts as a
 * plugin of the page, so `object-src 'none'` would leave it blank. The file is written by the API
 * and holds no script; none could run.
 */
export const PDF_POLICY = "script-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}
