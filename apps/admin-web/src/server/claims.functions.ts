import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { failureFrom, handleUnauthorized, NotAuthenticatedError, withApi } from './api';
import { call, type Result } from './call';

/**
 * Claims for wrong or missing items (T-PAYMENT-009). The API checks access, computes every
 * amount and asks for two people; the BFF only forwards.
 */
export type Claim = components['schemas']['StaffClaimDto'];
export type ClaimProposal = components['schemas']['ClaimProposalDto'];
export type CourierReview = components['schemas']['CourierReviewDto'];

export const CLAIM_STATUSES = [
  'OPEN',
  'REPLACEMENT_OFFERED',
  'REPLACEMENT_ACCEPTED',
  'PROPOSED',
  'DECIDED',
  'REPLACED',
] as const;
export const CLAIM_RESULTS = [
  'STORE_AT_FAULT',
  'PLATFORM_AT_FAULT',
  'NOT_PROVED',
  'CAUSE_UNKNOWN',
] as const;
export const COURIER_FINDINGS = ['AT_FAULT', 'NOT_AT_FAULT'] as const;

const uuid = z.uuid();
const key = z.string().min(8).max(128);
const idem = (idempotencyKey: string) => ({ 'Idempotency-Key': idempotencyKey });

export const claimList = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: uuid.optional(),
      status: z.enum(CLAIM_STATUSES).optional(),
      orderId: uuid.optional(),
      cursor: uuid.optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<{ items: Claim[]; nextCursor: string | null }>> => {
    try {
      return await withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/claims', { params: { query: data } });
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
  });

/** A link to the customer's photo; asked for only when opened, since the API records it. */
export const claimPhotoLink = createServerFn({ method: 'POST' })
  .validator(z.object({ claimId: uuid }))
  .handler(async ({ data }) =>
    call<components['schemas']['EvidenceLinkDto']>((api) =>
      api.GET('/api/v1/admin/claims/{claimId}/photo', { params: { path: data } }),
    ),
  );

export const claimPropose = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      claimId: uuid,
      idempotencyKey: key,
      result: z.enum(CLAIM_RESULTS),
      goodwill: z.boolean().optional(),
      note: z.string().trim().min(3).max(1000),
    }),
  )
  .handler(async ({ data: { claimId, idempotencyKey, ...body } }) =>
    call<Claim>((api) =>
      api.POST('/api/v1/admin/claims/{claimId}/proposals', {
        params: { path: { claimId }, header: idem(idempotencyKey) },
        body,
      }),
    ),
  );

export const claimDecide = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      proposalId: uuid,
      idempotencyKey: key,
      decision: z.enum(['approve', 'reject', 'withdraw']),
      note: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data: { proposalId, idempotencyKey, decision, note } }) =>
    call<Claim>((api) => {
      const params = { path: { proposalId }, header: idem(idempotencyKey) };
      if (decision === 'approve') {
        return api.POST('/api/v1/admin/claim-proposals/{proposalId}/approve', {
          params,
          body: note ? { note } : {},
        });
      }
      if (decision === 'reject') {
        return api.POST('/api/v1/admin/claim-proposals/{proposalId}/reject', {
          params,
          body: { note: note ?? '' },
        });
      }
      return api.POST('/api/v1/admin/claim-proposals/{proposalId}/withdraw', { params });
    }),
  );

export const claimReplacementOutcome = createServerFn({ method: 'POST' })
  .validator(
    z.object({ claimId: uuid, delivered: z.boolean(), note: z.string().trim().min(3).max(500) }),
  )
  .handler(async ({ data: { claimId, ...body } }) =>
    call<Claim>((api) =>
      api.POST('/api/v1/admin/claims/{claimId}/replacement-outcome', {
        params: { path: { claimId } },
        body,
      }),
    ),
  );

export const claimReviewPropose = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      claimId: uuid,
      finding: z.enum(COURIER_FINDINGS),
      note: z.string().trim().min(3).max(1000),
    }),
  )
  .handler(async ({ data: { claimId, ...body } }) =>
    call<Claim>((api) =>
      api.POST('/api/v1/admin/claims/{claimId}/courier-reviews', {
        params: { path: { claimId } },
        body,
      }),
    ),
  );

export const claimReviewDecide = createServerFn({ method: 'POST' })
  .validator(z.object({ reviewId: uuid, confirm: z.boolean() }))
  .handler(async ({ data: { reviewId, confirm } }) =>
    call<Claim>((api) =>
      confirm
        ? api.POST('/api/v1/admin/claim-courier-reviews/{reviewId}/confirm', {
            params: { path: { reviewId } },
            body: {},
          })
        : api.POST('/api/v1/admin/claim-courier-reviews/{reviewId}/reject', {
            params: { path: { reviewId } },
            body: {},
          }),
    ),
  );
