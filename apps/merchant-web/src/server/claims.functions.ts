import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { failureFrom, handleUnauthorized, NotAuthenticatedError, withApi } from './api';
import { callApi, type Result } from './call';

/**
 * Claims for wrong or missing items of this branch (T-PAYMENT-009). The API checks membership,
 * branch scope and capability on every call, and sends no customer details.
 */
export type StoreClaim = components['schemas']['StoreClaimDto'];

const branch = z.object({ storeId: z.uuid() });
const claim = branch.extend({ claimId: z.uuid() });
const note = z.string().trim().max(500).optional();

export const listClaims = createServerFn({ method: 'GET' })
  .validator(branch.extend({ cursor: z.uuid().optional() }))
  .handler(
    async ({ data }): Promise<Result<{ items: StoreClaim[]; nextCursor: string | null }>> => {
      try {
        return await withApi(async (api) => {
          const res = await api.GET('/api/v1/merchant/stores/{storeId}/claims', {
            params: {
              path: { storeId: data.storeId },
              query: { limit: 20, ...(data.cursor ? { cursor: data.cursor } : {}) },
            },
          });
          if (!res.data) {
            handleUnauthorized(res.response.status);
            return { ok: false as const, error: failureFrom(res.error) };
          }
          const meta = res.data.meta as { nextCursor?: string | null } | undefined;
          return {
            ok: true as const,
            value: { items: res.data.data, nextCursor: meta?.nextCursor ?? null },
          };
        });
      } catch (error) {
        if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
        throw error;
      }
    },
  );

export const claimPhoto = createServerFn({ method: 'POST' })
  .validator(claim)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/claims/{claimId}/photo', {
        params: { path: data },
      }),
    ),
  );

export const answerClaim = createServerFn({ method: 'POST' })
  .validator(claim.extend({ response: z.enum(['AGREE', 'DISAGREE', 'UNSURE']), note }))
  .handler(async ({ data: { storeId, claimId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/claims/{claimId}/answer', {
        params: { path: { storeId, claimId } },
        body,
      }),
    ),
  );

export const offerReplacement = createServerFn({ method: 'POST' })
  .validator(claim.extend({ note }))
  .handler(async ({ data: { storeId, claimId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/claims/{claimId}/replacement', {
        params: { path: { storeId, claimId } },
        body,
      }),
    ),
  );

export const withdrawReplacement = createServerFn({ method: 'POST' })
  .validator(claim)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/claims/{claimId}/replacement/withdraw', {
        params: { path: data },
      }),
    ),
  );
