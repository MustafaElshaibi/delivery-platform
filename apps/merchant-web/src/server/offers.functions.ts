import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { failureFrom, handleUnauthorized, NotAuthenticatedError, withApi } from './api';
import { callApi } from './call';

/**
 * A branch's own offers (ADR-0048). The API checks membership, branch scope, `offers.manage`,
 * the market's limits and every state and version rule; the BFF only forwards the session.
 */
const storeRef = z.object({ storeId: z.uuid() });
const offerRef = storeRef.extend({ offerId: z.uuid() });
const minor = z.string().regex(/^[1-9][0-9]{0,15}$/);
const version = z.number().int().min(0);

export const listOffers = createServerFn({ method: 'GET' })
  .validator(storeRef.extend({ cursor: z.uuid().optional() }))
  .handler(async ({ data }) => {
    try {
      return await withApi(async (api) => {
        const res = await api.GET('/api/v1/merchant/stores/{storeId}/offers', {
          params: {
            path: { storeId: data.storeId },
            query: data.cursor ? { cursor: data.cursor } : {},
          },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return {
          ok: true as const,
          items: res.data.data,
          nextCursor: res.data.meta?.nextCursor ?? null,
        };
      });
    } catch (error) {
      if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
      throw error;
    }
  });

export const createOffer = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      offer: z.object({
        name: z.string().min(1).max(80),
        nameAr: z.string().max(80).optional(),
        discountType: z.enum(['PERCENTAGE', 'FIXED']),
        rateBps: z.number().int().min(1).max(10_000).optional(),
        maxDiscountMinor: minor.optional(),
        amountMinor: minor.optional(),
        productIds: z.array(z.uuid()).max(200).optional(),
        minItemsMinor: minor.optional(),
        firstOrderOnly: z.boolean(),
        startsAt: z.iso.datetime(),
        endsAt: z.iso.datetime(),
        budgetMinor: minor.optional(),
        perCustomerLimit: z.number().int().min(1).max(1000).optional(),
      }),
    }),
  )
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/offers', {
        params: { path: { storeId: data.storeId } },
        body: data.offer,
      }),
    ),
  );

export const moveOffer = createServerFn({ method: 'POST' })
  .validator(
    offerRef.extend({
      move: z.enum(['activate', 'pause', 'resume', 'end']),
      expectedVersion: version,
    }),
  )
  .handler(async ({ data: { storeId, offerId, move, expectedVersion } }) =>
    callApi((api) =>
      api.POST(`/api/v1/merchant/stores/{storeId}/offers/{offerId}/${move}`, {
        params: { path: { storeId, offerId } },
        body: { expectedVersion },
      }),
    ),
  );

export const raiseOfferBudget = createServerFn({ method: 'POST' })
  .validator(offerRef.extend({ budgetMinor: minor, expectedVersion: version }))
  .handler(async ({ data: { storeId, offerId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/offers/{offerId}/budget', {
        params: { path: { storeId, offerId } },
        body,
      }),
    ),
  );
