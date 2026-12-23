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

/** Signs an account out everywhere without suspending it (ASVS 7.4.5). */
export const endUserSessions = createServerFn({ method: 'POST' })
  .validator(z.object({ userId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/users/{userId}/sessions/revoke', {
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

const IDENTITY_CHECKS = ['IN_PERSON', 'KNOWN_MANAGER', 'ONBOARDING_DOCUMENTS'] as const;

/** Removes a lost second factor (D-061c). The API allows only super administrators. */
export const resetUserMfa = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      userId: z.uuid(),
      reason: z.string().trim().min(3).max(500),
      identityCheck: z.enum(IDENTITY_CHECKS),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/users/{userId}/mfa/reset', {
          params: { path: { userId: data.userId } },
          body: { reason: data.reason, identityCheck: data.identityCheck },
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

const PLATFORM_ROLES = ['SUPER_ADMIN', 'OPS_ADMIN', 'FINANCE', 'SUPPORT'] as const;
const ALL_ROLES = [...PLATFORM_ROLES, 'CUSTOMER', 'COURIER'] as const;

/**
 * Creates a platform staff account. The API requires roles.platform.manage; the new account has
 * no usable password until the person completes "Reset password" with the code sent to their
 * email (which also proves they control it).
 */
export const createStaff = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      email: z.email(),
      displayName: z.string().trim().min(1).max(80),
      role: z.enum(PLATFORM_ROLES),
    }),
  )
  .handler(async ({ data }): Promise<Result<{ userId: string }>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/staff', { body: data });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true, userId: res.data.data.userId };
      }),
    ),
  );

export const grantRole = createServerFn({ method: 'POST' })
  .validator(z.object({ userId: z.uuid(), role: z.enum(ALL_ROLES) }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/users/{userId}/roles', {
          params: { path: { userId: data.userId } },
          body: { role: data.role },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const revokeRole = createServerFn({ method: 'POST' })
  .validator(z.object({ userId: z.uuid(), role: z.enum(ALL_ROLES) }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.DELETE('/api/v1/admin/users/{userId}/roles/{role}', {
          params: { path: { userId: data.userId, role: data.role } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** D-021 no-show review: the API computes the block and checks who may lift it. */
export const getCashBlock = createServerFn({ method: 'GET' })
  .validator(z.object({ userId: z.uuid() }))
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/customers/{customerId}/cash-block', {
          params: { path: { customerId: data.userId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, block: res.data.data };
      }),
    ),
  );

export const liftCashBlock = createServerFn({ method: 'POST' })
  .validator(z.object({ userId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/customers/{customerId}/cash-block/lift', {
          params: { path: { customerId: data.userId } },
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
