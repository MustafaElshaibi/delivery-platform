import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { type ApiFailure, failureFrom, handleUnauthorized, withApi } from './api';

/** Confirms identity again for a sensitive action (T-AUTH-018). The API checks and audits it. */
export const stepUp = createServerFn({ method: 'POST' })
  .validator(
    z.union([
      z.object({ code: z.string().regex(/^\d{6}$/) }),
      z.object({ password: z.string().min(1).max(200) }),
    ]),
  )
  .handler(async ({ data }): Promise<{ ok: true } | { ok: false; error: ApiFailure }> =>
    withApi(async (api) => {
      const res = await api.POST('/api/v1/auth/step-up', { body: data });
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false, error: failureFrom(res.error) };
      }
      return { ok: true };
    }),
  );
