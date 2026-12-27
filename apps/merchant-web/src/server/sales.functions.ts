import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { SALES_PERIODS } from '../lib/sales';
import { callApi } from './call';

/** A branch's sales (T-MERCHANT-011). The API checks branch scope and the `sales.view` capability. */
export const getSales = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid(), days: z.literal(SALES_PERIODS) }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/sales', {
        params: { path: { storeId: data.storeId }, query: { days: data.days } },
      }),
    ),
  );
