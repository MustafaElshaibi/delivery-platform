// Which servers a load test may hit. No k6 imports, so `node --test` can check it.

/**
 * Real production host names, once they exist (D-026 has chosen none). A listed host and its
 * subdomains are refused whatever else is set. LOAD_FORBIDDEN_HOSTS adds more for one run.
 */
export const PRODUCTION_HOSTS = [];

/** Payment providers are never a load target, not even their sandboxes. */
const PROVIDER_HOSTS = ['stripe.com', 'stripe.network'];

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

const within = (host, domain) => host === domain || host.endsWith(`.${domain}`);

/**
 * The base URL to test, or an Error. A target is never assumed, and one that is not this machine
 * must be named a second time in LOAD_ALLOW_HOST.
 */
export function resolveTarget(env) {
  const url = (env.BASE_URL || '').trim().replace(/\/+$/, '');
  if (!url)
    throw new Error(
      'Refused: set BASE_URL to the staging API, for example https://api.staging.example',
    );
  // Scheme, host and port only: credentials, paths and queries are refused.
  const match = /^https?:\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/.exec(url);
  if (!match) throw new Error('Refused: BASE_URL must be http(s)://host[:port], nothing else');
  const host = match[1].toLowerCase().replace(/\.$/, '');
  const forbidden = [
    ...PRODUCTION_HOSTS,
    ...PROVIDER_HOSTS,
    ...(env.LOAD_FORBIDDEN_HOSTS || '').split(','),
  ]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (forbidden.some((h) => within(host, h))) {
    throw new Error(`Refused: ${host} is a production or payment provider host`);
  }
  if (!LOCAL_HOSTS.includes(host) && (env.LOAD_ALLOW_HOST || '').trim().toLowerCase() !== host) {
    throw new Error(
      `Refused: set LOAD_ALLOW_HOST=${host} to confirm this is a disposable staging server`,
    );
  }
  return url;
}
