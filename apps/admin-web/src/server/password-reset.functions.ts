import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { anonymousApi, type ApiFailure, failureFrom } from './api';

type Result<T> = ({ ok: true } & T) | { ok: false; error: ApiFailure };

/**
 * Public password reset (also how newly created staff set their first password). The API answers
 * the same way whether or not the account exists, so this page cannot be used to discover
 * accounts. The request id stays in the page's memory only.
 */
export const requestPasswordReset = createServerFn({ method: 'POST' })
  .validator(z.object({ email: z.email() }))
  .handler(async ({ data }): Promise<Result<{ requestId: string }>> => {
    const res = await anonymousApi().POST('/api/v1/auth/password-reset/request', {
      body: { identifier: data.email },
    });
    if (!res.data) return { ok: false, error: failureFrom(res.error) };
    return { ok: true, requestId: res.data.data.requestId };
  });

export const confirmPasswordReset = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      requestId: z.uuid(),
      code: z.string().regex(/^\d{6}$/),
      newPassword: z.string().min(1).max(256),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> => {
    const res = await anonymousApi().POST('/api/v1/auth/password-reset/confirm', { body: data });
    if (!res.data) return { ok: false, error: failureFrom(res.error) };
    return { ok: true };
  });
