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

type Result<T> = ({ ok: true } & T) | { ok: false; error: ApiFailure };

async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

/**
 * All authorization happens in the NestJS API (permissions + escalation rules, ADR-0006);
 * the BFF only forwards the session and never decides access itself.
 */
export const getUser = createServerFn({ method: 'GET' })
  .validator(z.object({ userId: z.uuid() }))
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/users/{userId}', {
          params: { path: { userId: data.userId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, user: res.data.data };
      }),
    ),
  );

export const suspendUser = createServerFn({ method: 'POST' })
  .validator(z.object({ userId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/users/{userId}/suspend', {
          params: { path: { userId: data.userId } },
          body: { reason: data.reason },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const activateUser = createServerFn({ method: 'POST' })
  .validator(z.object({ userId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/users/{userId}/activate', {
          params: { path: { userId: data.userId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );
