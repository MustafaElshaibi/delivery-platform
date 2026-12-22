import { type ApiClient, createApiClient } from '@dp/api-client';
import { deleteCookie, getCookie, getRequestHeader, setCookie } from '@tanstack/react-start/server';
import { bffConfig } from './config';
import {
  needsRefresh,
  RefreshCoordinator,
  sealSession,
  sessionDataSchema,
  type SessionData,
  unsealSession,
} from './session-crypto';

/** Merchant web sessions: D-002c 7 d absolute / 12 h idle, enforced by the API; the cookie never outlives the absolute limit. */
const COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

function cookieName(): string {
  // __Host- binds the cookie to this exact origin (requires Secure, Path=/, no Domain). The name
  // differs from admin-web's: cookies are not isolated by port, so on localhost they would clash.
  return bffConfig().COOKIE_SECURE ? '__Host-dp_merchant_session' : 'dp_merchant_session';
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: bffConfig().COOKIE_SECURE,
    sameSite: 'strict' as const, // merchant portal: no cross-site navigation needed
    path: '/',
  };
}

export function readSession(): SessionData | null {
  const raw = getCookie(cookieName());
  return raw ? unsealSession(raw, bffConfig().SESSION_SECRET) : null;
}

export function writeSession(data: SessionData): void {
  setCookie(cookieName(), sealSession(data, bffConfig().SESSION_SECRET), {
    ...cookieOptions(),
    maxAge: COOKIE_MAX_AGE_SECONDS,
  });
}

export function clearSession(): void {
  deleteCookie(cookieName(), cookieOptions());
}

export interface TokenResponse {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  sessionId: string;
  mfa: string;
}

export function toSessionData(tokens: TokenResponse): SessionData {
  return {
    v: 1,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    accessExpiresAt: Date.now() + tokens.accessTokenExpiresIn * 1000,
    sessionId: tokens.sessionId,
    mfa: sessionDataSchema.shape.mfa.parse(tokens.mfa),
  };
}

/**
 * The client's address chain as the reverse proxy set it. Passed on to the API, which trusts it
 * only from configured proxy ranges (TRUST_PROXY_SUBNETS); in production the BFF is reachable
 * only through the proxy, which overwrites the header with the real client address.
 */
function forwardedFor(): string | undefined {
  return getRequestHeader('x-forwarded-for') ?? undefined;
}

/** API client without credentials (login, password reset). */
export function anonymousApi(): ApiClient {
  return createApiClient({ baseUrl: bffConfig().API_BASE_URL, forwardedFor });
}

/**
 * What a sign-in passes on: the browser's user agent (the session list labels the device with
 * it) and the refresh token this browser still holds, so the API ends that session (ASVS 7.2.4).
 */
export function signInContext(): {
  present: { presentRefreshToken?: string };
  headers: Record<string, string>;
} {
  const held = readSession()?.refreshToken;
  const userAgent = getRequestHeader('user-agent');
  return {
    present: held ? { presentRefreshToken: held } : {},
    headers: userAgent ? { 'user-agent': userAgent } : {},
  };
}

/** Error code + message from the API's standard error envelope (ADR-0004). */
export interface ApiFailure {
  code: string;
  message: string;
  /** Field-level issues, e.g. the PostGIS reason for an invalid boundary. */
  details?: { field?: string; issue: string }[];
}

export class NotAuthenticatedError extends Error {
  constructor() {
    super('NOT_AUTHENTICATED');
    this.name = 'NotAuthenticatedError';
  }
}

export function failureFrom(error: unknown): ApiFailure {
  const body = error as
    { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined;
  const details = Array.isArray(body?.error?.details)
    ? body.error.details
        .filter(
          (d): d is { field?: unknown; issue: string } =>
            typeof d === 'object' &&
            d !== null &&
            typeof (d as { issue?: unknown }).issue === 'string',
        )
        .map((d) => ({
          ...(typeof d.field === 'string' ? { field: d.field } : {}),
          issue: d.issue,
        }))
    : [];
  return {
    code: typeof body?.error?.code === 'string' ? body.error.code : 'UNKNOWN_ERROR',
    message: typeof body?.error?.message === 'string' ? body.error.message : 'The request failed.',
    ...(details.length > 0 ? { details } : {}),
  };
}

const refreshes = new RefreshCoordinator<SessionData | null>();

async function refreshSession(session: SessionData): Promise<SessionData | null> {
  return refreshes.run(session.refreshToken, async () => {
    const { data } = await anonymousApi().POST('/api/v1/auth/refresh', {
      body: { refreshToken: session.refreshToken },
    });
    return data ? toSessionData(data.data) : null;
  });
}

/**
 * Runs `call` with an API client authenticated as the browser's session. Refreshes the access
 * token when it is about to expire (or the API answers 401 once), re-seals the cookie, and
 * clears it when the session is gone. Throws NotAuthenticatedError when there is no session.
 */
export async function withApi<T>(call: (api: ApiClient) => Promise<T>): Promise<T> {
  let session = readSession();
  if (!session) throw new NotAuthenticatedError();

  if (needsRefresh(session)) {
    session = await refreshSession(session);
    if (!session) {
      clearSession();
      throw new NotAuthenticatedError();
    }
    writeSession(session);
  }

  const current = session;
  const api = createApiClient({
    baseUrl: bffConfig().API_BASE_URL,
    getAccessToken: () => current.accessToken,
    forwardedFor,
  });
  return call(api);
}

/** For handlers: the API rejected the session (revoked/suspended) → drop the cookie. */
export function handleUnauthorized(status: number): void {
  if (status === 401) {
    clearSession();
    throw new NotAuthenticatedError();
  }
}
