import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { failureFrom, handleUnauthorized, NotAuthenticatedError, withApi } from './api';

export type TrialBalance = components['schemas']['TrialBalanceResponse'];
const query = z.object({
  marketId: z.uuid(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  asOf: z.iso.datetime(),
});
export const accountingTrialBalance = createServerFn({ method: 'GET' })
  .validator(query)
  .handler(async ({ data }) => {
    try {
      return await withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/accounting/trial-balance', {
          params: { query: data },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, value: res.data.data };
      });
    } catch (error) {
      if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
      throw error;
    }
  });
