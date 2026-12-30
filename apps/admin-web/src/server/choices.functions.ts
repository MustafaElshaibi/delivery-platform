import type { components } from '@dp/api-client';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { call } from './call';

/**
 * What the pickers of the console list (T-WEB-019). The API enforces the permission of each list
 * and masks contact details. POST, so that a typed name or phone number never enters a URL.
 */
export type Choice = components['schemas']['ChoiceDto'];
export type LedgerAccountChoice = components['schemas']['LedgerAccountChoiceDto'];

const page = {
  q: z.string().max(64).optional(),
  cursor: z.uuid().optional(),
  id: z.uuid().optional(),
};
const marketId = z.uuid().optional();

export const PARTY_TYPES = ['MERCHANT', 'COURIER', 'CUSTOMER', 'EMPLOYEE'] as const;

export const merchantChoices = createServerFn({ method: 'POST' })
  .validator(z.object({ ...page, marketId }))
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/merchants', { params: { query: data } })),
  );

export const cityChoices = createServerFn({ method: 'POST' })
  .validator(z.object({ q: page.q, id: page.id, marketId }))
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/cities', { params: { query: data } })),
  );

export const storeChoices = createServerFn({ method: 'POST' })
  .validator(z.object({ ...page, marketId, merchantId: z.uuid().optional() }))
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/stores', { params: { query: data } })),
  );

export const courierChoices = createServerFn({ method: 'POST' })
  .validator(z.object({ ...page, marketId }))
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/couriers', { params: { query: data } })),
  );

export const accountChoices = createServerFn({ method: 'POST' })
  .validator(z.object({ ...page, role: z.enum(['CUSTOMER', 'STAFF']).optional() }))
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/accounts', { params: { query: data } })),
  );

export const deliveryChoices = createServerFn({ method: 'POST' })
  .validator(
    z.object({ cursor: page.cursor, id: page.id, marketId, courierId: z.uuid().optional() }),
  )
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/deliveries', { params: { query: data } })),
  );

export const ledgerAccountChoices = createServerFn({ method: 'POST' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/ledger-accounts', { params: { query: data } })),
  );

export const ledgerPartyChoices = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ...page,
      marketId: z.uuid(),
      ownerType: z.enum(PARTY_TYPES),
      code: z.string().max(64).optional(),
    }),
  )
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/choices/ledger-parties', { params: { query: data } })),
  );
