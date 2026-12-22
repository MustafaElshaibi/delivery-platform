import * as OTPAuth from 'otpauth';
import pg from 'pg';
import { ADMIN_EMAIL, ADMIN_PASSWORD, API_URL, apiTestEnv } from './env';

/**
 * The setup super administrator of the real admin API. Global setup creates the account and
 * enrols its authenticator once per run; every test file then signs in with that authenticator
 * (a test file, or a restarted worker, does not share another's session).
 */

/** Set by global setup, inherited by the test workers. */
const TOTP_SECRET_ENV = 'E2E_SETUP_ADMIN_TOTP_SECRET';

/** Minimal JSON client for the real API (seeding only; the journey itself uses the browser). */
export async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { data?: T; error?: { code: string } };
  if (!res.ok || json.data === undefined) {
    throw new Error(`${method} ${path} → ${res.status} ${json.error?.code ?? ''}`);
  }
  return json.data;
}

function passwordSignIn(): Promise<{ accessToken: string }> {
  return api('POST', '/auth/login', {
    identifier: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
}

const authenticator = (secret: string) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });

/** Enrols the freshly created administrator (global setup). */
export async function enrolAdminMfa(): Promise<void> {
  const { accessToken } = await passwordSignIn();
  const { secret } = await api<{ secret: string }>('POST', '/me/mfa/totp/enroll', {}, accessToken);
  const code = authenticator(secret).generate();
  await api('POST', '/me/mfa/totp/activate', { code }, accessToken);
  process.env[TOTP_SECRET_ENV] = secret;
}

/**
 * A code the API's replay protection accepts: of a later 30 s step than the last one used. The
 * API also accepts the next step's code, so this waits (at most one step) only when that was used.
 */
async function unusedCode(secret: string): Promise<string> {
  const db = new pg.Client({ connectionString: apiTestEnv().DATABASE_URL });
  await db.connect();
  let lastStep: number;
  try {
    const result = await db.query<{ step: string | null }>(
      'SELECT mfa_last_used_step::text AS step FROM users WHERE email = $1',
      [ADMIN_EMAIL],
    );
    lastStep = Number(result.rows[0]?.step ?? 0);
  } finally {
    await db.end();
  }
  const stepStart = (lastStep + 1) * 30_000;
  const wait = stepStart - (Date.now() + 30_000);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 500));
  return authenticator(secret).generate({ timestamp: Math.max(stepStart + 1_000, Date.now()) });
}

let session: Promise<string> | undefined;

/** The setup super administrator's MFA-verified access token, one per test file run. */
export function adminToken(): Promise<string> {
  session ??= (async () => {
    const secret = process.env[TOTP_SECRET_ENV];
    if (!secret) throw new Error('Global setup did not enrol the setup administrator');
    const { accessToken } = await passwordSignIn();
    // Verification marks this session as MFA-satisfied on the server; the token stays the same.
    await api('POST', '/auth/mfa/verify', { code: await unusedCode(secret) }, accessToken);
    return accessToken;
  })();
  return session;
}
