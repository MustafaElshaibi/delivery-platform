import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

/**
 * The hold on outgoing provider money (ADR-0043). The BFF only forwards the session: the API
 * checks the permission, the recent sign-in and that two different people release, and audits.
 */

export type OutgoingState = components['schemas']['OutgoingMoneyStateDto'];
type Result = { ok: true; value: OutgoingState } | { ok: false; error: ApiFailure };

type Api = Parameters<Parameters<typeof withApi>[0]>[0];
interface ApiResponse {
  data?: { data: OutgoingState };
  error?: unknown;
  response: Response;
}

async function call(request: (api: Api) => Promise<ApiResponse>): Promise<Result> {
  try {
    return await withApi(async (api) => {
      const res = await request(api);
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
}

export const outgoingState = createServerFn({ method: 'GET' }).handler(async (): Promise<Result> =>
  call((api) => api.GET('/api/v1/admin/outgoing-money')),
);

const key = z.object({ idempotencyKey: z.uuid() });

export const outgoingAct = createServerFn({ method: 'POST' })
  .validator(
    z.discriminatedUnion('action', [
      key.extend({ action: z.literal('hold'), reason: z.string().trim().min(3).max(500) }),
      key.extend({ action: z.literal('propose'), evidence: z.string().trim().min(20).max(2000) }),
      key.extend({ action: z.literal('approve'), proposalId: z.uuid() }),
      key.extend({
        action: z.literal('reject'),
        proposalId: z.uuid(),
        note: z.string().trim().min(3).max(500),
      }),
    ]),
  )
  .handler(async ({ data }): Promise<Result> => {
    const params = { header: { 'Idempotency-Key': data.idempotencyKey } };
    return call((api) => {
      switch (data.action) {
        case 'hold':
          return api.POST('/api/v1/admin/outgoing-money/holds', {
            params,
            body: { reason: data.reason },
          });
        case 'propose':
          return api.POST('/api/v1/admin/outgoing-money/release-proposals', {
            params,
            body: { evidence: data.evidence },
          });
        case 'approve':
          return api.POST('/api/v1/admin/outgoing-money/release-proposals/approve', {
            params,
            body: { proposalId: data.proposalId },
          });
        case 'reject':
          return api.POST('/api/v1/admin/outgoing-money/release-proposals/reject', {
            params,
            body: { proposalId: data.proposalId, note: data.note },
          });
      }
    });
  });
