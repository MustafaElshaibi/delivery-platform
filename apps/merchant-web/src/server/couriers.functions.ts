import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { E164 } from '../lib/couriers';
import { callApi } from './call';

/**
 * The merchant's own couriers (T-DELIVERY-011, ADR-0041). The API checks membership, the
 * `couriers.manage` capability and branch scope on every call, and asks for a recent sign-in to
 * nominate or to end an employment. A phone number travels in a POST body only, never in a URL.
 */
const merchantRef = z.object({ merchantId: z.uuid() });

export const listCouriers = createServerFn({ method: 'GET' })
  .validator(merchantRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/couriers', {
        params: { path: { merchantId: data.merchantId } },
      }),
    ),
  );

export const listNominations = createServerFn({ method: 'GET' })
  .validator(merchantRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/couriers/nominations', {
        params: { path: { merchantId: data.merchantId } },
      }),
    ),
  );

export const nominateCourier = createServerFn({ method: 'POST' })
  .validator(
    merchantRef.extend({
      phone: z.string().regex(E164),
      allBranches: z.boolean(),
      storeIds: z.array(z.uuid()).max(100),
      vehicleType: z.enum(['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT']),
    }),
  )
  .handler(async ({ data: { merchantId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/merchants/{merchantId}/couriers/nominations', {
        params: { path: { merchantId } },
        body: { ...body, storeIds: body.allBranches ? [] : body.storeIds },
      }),
    ),
  );

export const revokeNomination = createServerFn({ method: 'POST' })
  .validator(merchantRef.extend({ nominationId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST(
        '/api/v1/merchant/merchants/{merchantId}/couriers/nominations/{nominationId}/revoke',
        { params: { path: data } },
      ),
    ),
  );

export const endCourier = createServerFn({ method: 'POST' })
  .validator(merchantRef.extend({ courierId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data: { reason, ...path } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/merchants/{merchantId}/couriers/{courierId}/end', {
        params: { path },
        body: { reason },
      }),
    ),
  );
