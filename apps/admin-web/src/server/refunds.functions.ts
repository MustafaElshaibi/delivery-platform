import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  CASE_KINDS,
  CASE_SORTS,
  CASE_STATUSES,
  CASH_REFUND_STATUSES,
  DISBURSEMENT_CHANNELS,
  MANUAL_REFUND_REASONS,
  REQUEST_STATUSES,
} from '../lib/refunds';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

/**
 * Refunds and payment reconciliation cases (T-WEB-016). One server function per API route, each
 * with its own validator, so a page can reach nothing else. The API checks every permission, the
 * recent sign-in, the two-person rules (by user id), the limits and the state, and audits each
 * step. The Idempotency-Key is made by the page for one attempt and passed through.
 *
 * No route here can mark a payment or a provider refund as successful.
 */

export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type RefundRequest = Schemas['RefundRequestDto'];
export type CashRefund = Schemas['CashRefundDto'];
export type OrderRefundsView = Schemas['OrderRefundsDto'];
export type Disbursement = Schemas['RefundDisbursementDto'];
export type PaymentCase = Schemas['PaymentCaseDto'];

/** The detail's snapshots, typed here: the generated schema leaves them open. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type PaymentCaseDetail = PaymentCase & {
  evidence: Json;
  resolutionEvidence: Json;
  payment: {
    status: string;
    currency: string;
    expectedMinor: string;
    capturedMinor: string;
  } | null;
  attempt: {
    id: string;
    status: string;
    providerKey: string;
    amountMinor: string;
    capturedMinor: string;
    refundReservedMinor: string;
    refundedMinor: string;
    providerSessionRef: string | null;
    providerPaymentRef: string | null;
  } | null;
  refund: {
    id: string;
    status: string;
    amountMinor: string;
    providerRefundRef: string | null;
  } | null;
};
export type RecheckResult = { result: string; case: PaymentCaseDetail };

/** One page of a list whose `data` is the array and whose cursor is in `meta`. */
export type Page<T> = { items: T[]; nextCursor?: string | null };

interface ApiResponse {
  data?: { data: unknown; meta?: unknown };
  error?: unknown;
  response: Response;
}

type Api = Parameters<Parameters<typeof withApi>[0]>[0];

async function call<T>(
  request: (api: Api) => Promise<ApiResponse>,
  read: (body: NonNullable<ApiResponse['data']>) => T = (body) => body.data as T,
): Promise<Result<T>> {
  try {
    return await withApi(async (api) => {
      const res = await request(api);
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, value: read(res.data) };
    });
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

function callPage<T>(request: (api: Api) => Promise<ApiResponse>): Promise<Result<Page<T>>> {
  return call<Page<T>>(request, (body) => ({
    items: body.data as T[],
    nextCursor: (body.meta as { nextCursor?: string | null } | undefined)?.nextCursor ?? null,
  }));
}

const uuid = z.uuid();
const key = z.string().min(8).max(128);
const version = z.number().int().min(0);
const minor = z.string().regex(/^[1-9][0-9]{0,15}$/);
const part = z.string().regex(/^[0-9]{1,16}$/);
const note = z.string().trim().min(3).max(500);
const longNote = z.string().trim().min(3).max(1000);

const idem = (idempotencyKey: string) => ({ 'Idempotency-Key': idempotencyKey });
// ── reads (payments.read) ───────────────────────────────────────────────────

/** Every refund of an order and what a new proposal would accept now. */
export const rfOrderRefunds = createServerFn({ method: 'GET' })
  .validator(z.object({ orderId: uuid }))
  .handler(async ({ data }): Promise<Result<OrderRefundsView>> =>
    call((api) => api.GET('/api/v1/admin/orders/{orderId}/refunds', { params: { path: data } })),
  );

export const rfRequests = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      status: z.enum(REQUEST_STATUSES).optional(),
      orderId: uuid.optional(),
      cursor: uuid.optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<RefundRequest>>> =>
    callPage((api) => api.GET('/api/v1/admin/refund-requests', { params: { query: data } })),
  );

export const rfCashRefunds = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: uuid.optional(),
      status: z.enum(CASH_REFUND_STATUSES).optional(),
      orderId: uuid.optional(),
      cursor: uuid.optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<CashRefund>>> =>
    callPage((api) => api.GET('/api/v1/admin/cash-refunds', { params: { query: data } })),
  );

export const rfCases = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      status: z.enum(CASE_STATUSES).optional(),
      kind: z.enum(CASE_KINDS).optional(),
      marketId: uuid.optional(),
      orderId: uuid.optional(),
      sort: z.enum(CASE_SORTS).optional(),
      cursor: uuid.optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<PaymentCase>>> =>
    callPage((api) => api.GET('/api/v1/admin/payment-cases', { params: { query: data } })),
  );

export const rfCase = createServerFn({ method: 'GET' })
  .validator(z.object({ caseId: uuid }))
  .handler(async ({ data }): Promise<Result<PaymentCaseDetail>> =>
    call((api) =>
      api.GET('/api/v1/admin/payment-cases/{id}', { params: { path: { id: data.caseId } } }),
    ),
  );

/** A 5-minute link to a disbursement's evidence (refunds.disburse; each link is audited). */
export const rfEvidenceLink = createServerFn({ method: 'GET' })
  .validator(z.object({ disbursementId: uuid }))
  .handler(async ({ data }): Promise<Result<{ url: string; expiresAt: string }>> =>
    call((api) =>
      api.GET('/api/v1/admin/refund-disbursements/{id}/evidence', {
        params: { path: { id: data.disbursementId } },
      }),
    ),
  );

// ── proposals ───────────────────────────────────────────────────────────────

/** refunds.propose, recent sign-in. Nothing is refunded until another person approves. */
export const rfProposeOnline = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      orderId: uuid,
      idempotencyKey: key,
      amountMinor: minor,
      reasonCode: z.enum(MANUAL_REFUND_REASONS),
      note: longNote,
      supersedesRefundId: uuid.optional(),
    }),
  )
  .handler(async ({ data: { orderId, idempotencyKey, ...body } }): Promise<Result<RefundRequest>> =>
    call((api) =>
      api.POST('/api/v1/admin/orders/{orderId}/refund-requests', {
        params: { path: { orderId }, header: idem(idempotencyKey) },
        body,
      }),
    ),
  );

/** refunds.propose, recent sign-in: repaying the overpayment a courier kept. */
export const rfProposeCash = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      orderId: uuid,
      idempotencyKey: key,
      amountMinor: minor,
      note: longNote,
      supersedesRefundId: uuid.optional(),
    }),
  )
  .handler(async ({ data: { orderId, idempotencyKey, ...body } }): Promise<Result<RefundRequest>> =>
    call((api) =>
      api.POST('/api/v1/admin/orders/{orderId}/cash-refund-requests', {
        params: { path: { orderId }, header: idem(idempotencyKey) },
        body,
      }),
    ),
  );

const allocation = z.object({
  merchantPayableReversalMinor: part,
  commissionReversalMinor: part,
  deliveryFeeReversalMinor: part,
  platformDiscountReversalMinor: part,
  platformAbsorbedMinor: part,
});

/** refunds.approve, recent sign-in; never the proposer. */
export const rfApproveRequest = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      requestId: uuid,
      idempotencyKey: key,
      expectedVersion: version,
      note: z.string().trim().max(500).optional(),
      allocation: allocation.optional(),
    }),
  )
  .handler(
    async ({ data: { requestId, idempotencyKey, ...body } }): Promise<Result<RefundRequest>> =>
      call((api) =>
        api.POST('/api/v1/admin/refund-requests/{id}/approve', {
          params: { path: { id: requestId }, header: idem(idempotencyKey) },
          body,
        }),
      ),
  );

/** refunds.approve, recent sign-in; never the proposer; a note is required. */
export const rfRejectRequest = createServerFn({ method: 'POST' })
  .validator(z.object({ requestId: uuid, idempotencyKey: key, expectedVersion: version, note }))
  .handler(
    async ({ data: { requestId, idempotencyKey, ...body } }): Promise<Result<RefundRequest>> =>
      call((api) =>
        api.POST('/api/v1/admin/refund-requests/{id}/reject', {
          params: { path: { id: requestId }, header: idem(idempotencyKey) },
          body,
        }),
      ),
  );

/** refunds.propose, recent sign-in; the proposer or a holder of refunds.approve. */
export const rfCancelRequest = createServerFn({ method: 'POST' })
  .validator(z.object({ requestId: uuid, idempotencyKey: key, expectedVersion: version }))
  .handler(
    async ({ data: { requestId, idempotencyKey, ...body } }): Promise<Result<RefundRequest>> =>
      call((api) =>
        api.POST('/api/v1/admin/refund-requests/{id}/cancel', {
          params: { path: { id: requestId }, header: idem(idempotencyKey) },
          body,
        }),
      ),
  );

// ── cash payout (refunds.disburse, recent sign-in) ──────────────────────────

export const rfRecordDisbursement = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      refundId: uuid,
      idempotencyKey: key,
      channel: z.enum(DISBURSEMENT_CHANNELS),
      evidenceFileId: uuid,
    }),
  )
  .handler(async ({ data: { refundId, idempotencyKey, ...body } }): Promise<Result<Disbursement>> =>
    call((api) =>
      api.POST('/api/v1/admin/refunds/{refundId}/disbursement', {
        params: { path: { refundId }, header: idem(idempotencyKey) },
        body,
      }),
    ),
  );

/** Never the person who recorded it. */
export const rfConfirmDisbursement = createServerFn({ method: 'POST' })
  .validator(z.object({ disbursementId: uuid, idempotencyKey: key, expectedVersion: version }))
  .handler(
    async ({ data: { disbursementId, idempotencyKey, ...body } }): Promise<Result<Disbursement>> =>
      call((api) =>
        api.POST('/api/v1/admin/refund-disbursements/{id}/confirm', {
          params: { path: { id: disbursementId }, header: idem(idempotencyKey) },
          body,
        }),
      ),
  );

/** Never the person who recorded it. */
export const rfRejectDisbursement = createServerFn({ method: 'POST' })
  .validator(
    z.object({ disbursementId: uuid, idempotencyKey: key, expectedVersion: version, reason: note }),
  )
  .handler(
    async ({ data: { disbursementId, idempotencyKey, ...body } }): Promise<Result<Disbursement>> =>
      call((api) =>
        api.POST('/api/v1/admin/refund-disbursements/{id}/reject', {
          params: { path: { id: disbursementId }, header: idem(idempotencyKey) },
          body,
        }),
      ),
  );

// ── payment cases (payments.reconcile, recent sign-in) ──────────────────────

/** The route takes no Idempotency-Key and no version: it only applies what the provider says. */
export const rfRecheckCase = createServerFn({ method: 'POST' })
  .validator(z.object({ caseId: uuid }))
  .handler(async ({ data }): Promise<Result<RecheckResult>> =>
    call((api) =>
      api.POST('/api/v1/admin/payment-cases/{id}/recheck', {
        params: { path: { id: data.caseId } },
      }),
    ),
  );

export const rfProposeNotFound = createServerFn({ method: 'POST' })
  .validator(z.object({ caseId: uuid, idempotencyKey: key, expectedVersion: version, note }))
  .handler(
    async ({ data: { caseId, idempotencyKey, ...body } }): Promise<Result<PaymentCaseDetail>> =>
      call((api) =>
        api.POST('/api/v1/admin/payment-cases/{id}/propose-resolution', {
          params: { path: { id: caseId }, header: idem(idempotencyKey) },
          body: { resolution: 'PROVIDER_NOT_FOUND', ...body },
        }),
      ),
  );

/** Never the proposer. The API asks the provider again before it applies anything. */
export const rfApproveResolution = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      caseId: uuid,
      idempotencyKey: key,
      expectedVersion: version,
      note: z.string().trim().max(500).optional(),
    }),
  )
  .handler(
    async ({ data: { caseId, idempotencyKey, ...body } }): Promise<Result<PaymentCaseDetail>> =>
      call((api) =>
        api.POST('/api/v1/admin/payment-cases/{id}/approve-resolution', {
          params: { path: { id: caseId }, header: idem(idempotencyKey) },
          body,
        }),
      ),
  );

/** Never the proposer; a note is required. */
export const rfRejectResolution = createServerFn({ method: 'POST' })
  .validator(z.object({ caseId: uuid, idempotencyKey: key, expectedVersion: version, note }))
  .handler(
    async ({ data: { caseId, idempotencyKey, ...body } }): Promise<Result<PaymentCaseDetail>> =>
      call((api) =>
        api.POST('/api/v1/admin/payment-cases/{id}/reject-resolution', {
          params: { path: { id: caseId }, header: idem(idempotencyKey) },
          body,
        }),
      ),
  );
