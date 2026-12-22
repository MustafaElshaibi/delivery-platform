import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/**
 * A branch's customer reviews, read only (T-REVIEW-001). The API checks membership, branch
 * scope and the `reviews.view` capability, and returns no customer details.
 */
export const listReviews = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid(), cursor: z.uuid().optional() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/reviews', {
        params: {
          path: { storeId: data.storeId },
          query: { limit: 20, ...(data.cursor ? { cursor: data.cursor } : {}) },
        },
      }),
    ),
  );
