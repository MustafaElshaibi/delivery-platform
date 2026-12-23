import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  anonymousApi,
  type ApiFailure,
  clearSession,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  readSession,
  signInContext,
  toSessionData,
  withApi,
  writeSession,
} from './api';

type Result<T> = ({ ok: true } & T) | { ok: false; error: ApiFailure };

/** Converts "no session" into a navigation to /login for protected server functions. */
async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

function markMfaSatisfied(): void {
  const session = readSession();
  if (session) writeSession({ ...session, mfa: 'SATISFIED' });
}

/** Session state for route guards. Never throws for anonymous users. */
export const getAuthState = createServerFn({ method: 'GET' }).handler(async () => {
  try {
    return await withApi(async (api) => {
      const { data, response } = await api.GET('/api/v1/me');
      if (!data) {
        handleUnauthorized(response.status);
        throw new Error(`Profile request failed (${response.status})`);
      }
      return {
        authenticated: true as const,
        // Asked of the API every time, not read from the cookie: the requirement can appear on an
        // open session (a member who becomes owner or staff member).
        mfa: data.data.mfaState,
        profile: data.data,
      };
    });
  } catch (error) {
    if (error instanceof NotAuthenticatedError) return { authenticated: false as const };
    throw error;
  }
});

export const login = createServerFn({ method: 'POST' })
  .validator(z.object({ email: z.string().min(3).max(254), password: z.string().min(1).max(256) }))
  .handler(async ({ data }): Promise<Result<{ mfa: string }>> => {
    const { present, headers } = signInContext();
    const result = await anonymousApi().POST('/api/v1/auth/login', {
      body: {
        identifier: data.email,
        password: data.password,
        clientType: 'MERCHANT_WEB',
        ...present,
      },
      headers,
    });
    if (!result.data) return { ok: false, error: failureFrom(result.error) };
    const session = toSessionData(result.data.data);
    writeSession(session);
    return { ok: true, mfa: session.mfa };
  });

export const logout = createServerFn({ method: 'POST' }).handler(async () => {
  try {
    await withApi((api) => api.POST('/api/v1/auth/logout'));
  } catch {
    // Already signed out or the API is unreachable: the cookie is cleared regardless.
  }
  clearSession();
  return { ok: true as const };
});

export const beginMfaEnrollment = createServerFn({ method: 'POST' }).handler(
  async (): Promise<Result<{ secret: string; otpauthUri: string; qrDataUrl: string }>> =>
    authenticated(() =>
      withApi(async (api) => {
        const { data, error, response } = await api.POST('/api/v1/me/mfa/totp/enroll');
        if (!data) {
          handleUnauthorized(response.status);
          return { ok: false, error: failureFrom(error) };
        }
        const qrDataUrl = await QRCode.toDataURL(data.data.otpauthUri, { margin: 1, width: 220 });
        return { ok: true, secret: data.data.secret, otpauthUri: data.data.otpauthUri, qrDataUrl };
      }),
    ),
);

export const activateMfa = createServerFn({ method: 'POST' })
  .validator(z.object({ code: z.string().regex(/^\d{6}$/), endOtherSessions: z.boolean() }))
  .handler(async ({ data }): Promise<Result<{ recoveryCodes: string[] }>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/me/mfa/totp/activate', { body: data });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        markMfaSatisfied();
        return { ok: true, recoveryCodes: res.data.data.recoveryCodes };
      }),
    ),
  );

export const verifyMfa = createServerFn({ method: 'POST' })
  .validator(
    z.union([
      z.object({ code: z.string().regex(/^\d{6}$/) }),
      z.object({ recoveryCode: z.string().regex(/^[0-9a-f]{5}-[0-9a-f]{5}$/i) }),
    ]),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/auth/mfa/verify', { body: data });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        markMfaSatisfied();
        return { ok: true };
      }),
    ),
  );
