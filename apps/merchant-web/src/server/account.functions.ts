import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

type Done = { ok: true } | { ok: false; error: ApiFailure };

/** A wrong current password is a 401 too, and must not drop the session. */
export const changePassword = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      currentPassword: z.string().min(1).max(256),
      newPassword: z.string().min(1).max(256),
    }),
  )
  .handler(async ({ data }): Promise<Done> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/me/password', { body: data });
        if (!res.data) {
          const error = failureFrom(res.error);
          if (error.code !== 'INVALID_CREDENTIALS') handleUnauthorized(res.response.status);
          return { ok: false, error };
        }
        return { ok: true };
      }),
    ),
  );

/** The new codes are returned once and kept only in the page that shows them (D-061a). */
export const newRecoveryCodes = createServerFn({ method: 'POST' }).handler(
  async (): Promise<{ ok: true; recoveryCodes: string[] } | { ok: false; error: ApiFailure }> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/me/mfa/recovery-codes');
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true, recoveryCodes: res.data.data.recoveryCodes };
      }),
    ),
);

export const turnOffMfa = createServerFn({ method: 'POST' }).handler(async (): Promise<Done> =>
  authenticated(() =>
    withApi(async (api) => {
      const res = await api.DELETE('/api/v1/me/mfa/totp');
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false, error: failureFrom(res.error) };
      }
      return { ok: true };
    }),
  ),
);

export const listSessions = createServerFn({ method: 'GET' }).handler(async () =>
  authenticated(() =>
    withApi(async (api) => {
      const res = await api.GET('/api/v1/me/sessions');
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, sessions: res.data.data };
    }),
  ),
);

export const endSession = createServerFn({ method: 'POST' })
  .validator(z.object({ sessionId: z.uuid() }))
  .handler(async ({ data }): Promise<Done> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.DELETE('/api/v1/me/sessions/{sessionId}', {
          params: { path: { sessionId: data.sessionId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const endOtherSessions = createServerFn({ method: 'POST' }).handler(
  async (): Promise<Done> =>
    authenticated(() =>
      withApi(async (api) => {
        const list = await api.GET('/api/v1/me/sessions');
        if (!list.data) {
          handleUnauthorized(list.response.status);
          return { ok: false, error: failureFrom(list.error) };
        }
        for (const session of list.data.data.filter((s) => !s.current)) {
          const res = await api.DELETE('/api/v1/me/sessions/{sessionId}', {
            params: { path: { sessionId: session.id } },
          });
          if (!res.data) {
            handleUnauthorized(res.response.status);
            return { ok: false, error: failureFrom(res.error) };
          }
        }
        return { ok: true };
      }),
    ),
);
