import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/** The owner's own statements, read only (T-WEB-005). The API checks membership and capability. */
const ofMerchant = z.object({ merchantId: z.uuid(), cursor: z.string().max(512).optional() });
const ofStatement = z.object({
  merchantId: z.uuid(),
  statementId: z.uuid(),
  /** The nextAfterLine of the previous page of lines. */
  afterLine: z.number().int().min(0).optional(),
});

export const listSettlements = createServerFn({ method: 'GET' })
  .validator(ofMerchant)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/settlements', {
        params: {
          path: { merchantId: data.merchantId },
          query: { limit: 50, ...(data.cursor ? { cursor: data.cursor } : {}) },
        },
      }),
    ),
  );

export const getSettlement = createServerFn({ method: 'GET' })
  .validator(ofStatement)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/settlements/{statementId}', {
        params: {
          path: { merchantId: data.merchantId, statementId: data.statementId },
          query: data.afterLine === undefined ? {} : { afterLine: data.afterLine },
        },
      }),
    ),
  );

/** What the merchant owes against its limit (D-074); amounts only for who may see statements. */
export const getStoreAccount = createServerFn({ method: 'GET' })
  .validator(z.object({ merchantId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/account', {
        params: { path: { merchantId: data.merchantId } },
      }),
    ),
  );
