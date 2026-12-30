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
 * Finance (R10): settlement statements, payouts, destinations, collections, adjustments and the
 * posting-rule listing. The BFF forwards the session; the API checks every permission, the
 * four-eyes rules (by user id) and the recent-sign-in rule, and audits each step. Writes go
 * through one allow-listed action table so a page can never reach another route.
 */

export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type Statement = Schemas['StatementDto'];
export type StatementLine = Schemas['StatementLineDto'];
export type SettlementRun = Schemas['SettlementRunDto'];
export type Payout = Schemas['PayoutDto'];
export type PayoutCase = Schemas['PayoutCaseDto'];
export type Destination = Schemas['DestinationDto'];
export type Collection = Schemas['CollectionDto'];
export type Adjustment = Schemas['AdjustmentDto'];
export type PostingRule = Schemas['PostingRuleDto'];
export type OfficeCashRecord = Schemas['OfficeCashRecordDto'];
export type OfficeCashOverview = Schemas['OfficeCashOverviewDto'];
export type FinancialPosition = Schemas['FinancialPositionDto'];
export type IncomeSummary = Schemas['IncomeSummaryDto'];
export type Movements = Schemas['MovementsReportDto'];
export type PayoutReport = Schemas['PayoutReportDto'];
export type InFlightReport = Schemas['InFlightReportDto'];
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Page<T> = { items: T[]; nextCursor?: string | null };

interface ApiResponse<T> {
  data?: { data: T };
  error?: unknown;
  response: Response;
}

type Api = Parameters<Parameters<typeof withApi>[0]>[0];

async function call<T>(request: (api: Api) => Promise<ApiResponse<T>>): Promise<Result<T>> {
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

const uuid = z.uuid();
const cursor = z.string().max(512).optional();
const STREAMS = ['MERCHANT', 'COURIER_EARNINGS'] as const;
const STATEMENT_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'PAYOUT_PROCESSING',
  'PARTIALLY_PAID',
  'PAYOUT_FAILED',
  'PAYOUT_UNKNOWN',
  'PAID',
  'CARRIED_FORWARD',
  'VOIDED',
] as const;
const PAYOUT_STATUSES = [
  'PREPARED',
  'APPROVED',
  'PROCESSING',
  'UNKNOWN',
  'SUCCEEDED',
  'FAILED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'RETURNED',
] as const;
const COLLECTION_STATUSES = ['RECORDED', 'CONFIRMED', 'REJECTED'] as const;
const ADJUSTMENT_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'EXPIRED'] as const;

export const finStatements = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: uuid,
      stream: z.enum(STREAMS).optional(),
      status: z.enum(STATEMENT_STATUSES).optional(),
      partyId: uuid.optional(),
      cursor,
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<Statement>>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/statements', {
        params: { query: { ...data, limit: 50 } },
      }),
    ),
  );

export const finStoreDebts = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: uuid }))
  .handler(async ({ data }): Promise<Result<Schemas['StoreDebtsDto']>> =>
    call((api) => api.GET('/api/v1/admin/store-debts', { params: { query: data } })),
  );

export const finStatement = createServerFn({ method: 'GET' })
  .validator(z.object({ statementId: uuid }))
  .handler(async ({ data }): Promise<Result<Statement>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/statements/{statementId}', {
        params: { path: { statementId: data.statementId } },
      }),
    ),
  );

export const finStatementLines = createServerFn({ method: 'GET' })
  .validator(z.object({ statementId: uuid, afterLine: z.number().int().min(0).optional() }))
  .handler(
    async ({ data }): Promise<Result<{ lines: StatementLine[]; nextAfterLine?: number | null }>> =>
      call((api) =>
        api.GET('/api/v1/admin/settlements/statements/{statementId}/lines', {
          params: {
            path: { statementId: data.statementId },
            query: { ...(data.afterLine ? { afterLine: data.afterLine } : {}), limit: 100 },
          },
        }),
      ),
  );

export const finRuns = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: uuid, stream: z.enum(STREAMS).optional() }))
  .handler(async ({ data }): Promise<Result<Page<SettlementRun>>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/runs', { params: { query: { ...data, limit: 20 } } }),
    ),
  );

export const finPayouts = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: uuid.optional(),
      partyId: uuid.optional(),
      statementId: uuid.optional(),
      status: z.enum(PAYOUT_STATUSES).optional(),
      cursor,
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<Payout>>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/payouts', { params: { query: { ...data, limit: 50 } } }),
    ),
  );

export const finPayout = createServerFn({ method: 'GET' })
  .validator(z.object({ payoutId: uuid }))
  .handler(async ({ data }): Promise<Result<Payout>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/payouts/{payoutId}', {
        params: { path: { payoutId: data.payoutId } },
      }),
    ),
  );

export const finDestinations = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: uuid.optional(), partyId: uuid.optional(), cursor }))
  .handler(async ({ data }): Promise<Result<Page<Destination>>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/destinations', {
        params: { query: { ...data, limit: 50 } },
      }),
    ),
  );

export const finCollections = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      statementId: uuid.optional(),
      status: z.enum(COLLECTION_STATUSES).optional(),
      cursor,
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<Collection>>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/collections', {
        params: { query: { ...data, limit: 50 } },
      }),
    ),
  );

export const finAdjustments = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: uuid.optional(),
      partyId: uuid.optional(),
      status: z.enum(ADJUSTMENT_STATUSES).optional(),
      cursor,
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<Adjustment>>> =>
    call((api) =>
      api.GET('/api/v1/admin/ledger/adjustments', { params: { query: { ...data, limit: 50 } } }),
    ),
  );

const OFFICE_CASH_TYPES = [
  'BANK_DEPOSIT',
  'OFFICE_COUNT',
  'SHORTAGE_RESOLUTION',
  'OVERAGE_RETURN',
  'DEBT_REPAYMENT',
  'SHORTAGE_PAYMENT',
  'EXTRA_CASH',
  'EXTRA_CASH_RETURN',
  'COMPANY_TRANSFER',
  'BANK_CHARGE',
  'REVERSAL',
] as const;

export const finOfficeCashOverview = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: uuid }))
  .handler(async ({ data }): Promise<Result<OfficeCashOverview>> =>
    call((api) => api.GET('/api/v1/admin/office-cash/overview', { params: { query: data } })),
  );

export const finOfficeCashRecords = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: uuid,
      type: z.enum(OFFICE_CASH_TYPES).optional(),
      status: z.enum(['PROPOSED', 'CONFIRMED', 'REJECTED']).optional(),
      cursor,
    }),
  )
  .handler(async ({ data }): Promise<Result<Page<OfficeCashRecord>>> =>
    call((api) =>
      api.GET('/api/v1/admin/office-cash/records', { params: { query: { ...data, limit: 50 } } }),
    ),
  );

export const finOfficeCashEvidence = createServerFn({ method: 'GET' })
  .validator(z.object({ recordId: uuid, which: z.enum(['PROPOSAL', 'DECISION']) }))
  .handler(async ({ data }): Promise<Result<{ url: string }>> =>
    call((api) =>
      api.GET('/api/v1/admin/office-cash/records/{recordId}/evidence', {
        params: { path: { recordId: data.recordId }, query: { which: data.which } },
      }),
    ),
  );

export const finPostingRules = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<PostingRule[]>> =>
    call((api) => api.GET('/api/v1/admin/accounting/posting-rules')),
);

export const finReturnEvidence = createServerFn({ method: 'GET' })
  .validator(z.object({ payoutId: uuid }))
  .handler(
    async ({ data }): Promise<Result<{ url: string }>> =>
      call((api) =>
        api.GET('/api/v1/admin/settlements/payouts/{payoutId}/return-evidence', {
          params: { path: { payoutId: data.payoutId } },
        }),
      ) as Promise<Result<{ url: string }>>,
  );

/** Evidence files (T-STORAGE-001): the BFF starts the upload; the browser PUTs to storage. */
export const EVIDENCE_PURPOSES = [
  'PAYOUT_EVIDENCE',
  'LEDGER_ADJUSTMENT_EVIDENCE',
  'REFUND_EVIDENCE',
  'OFFICE_CASH_EVIDENCE',
] as const;
export const EVIDENCE_FILE_TYPES = ['image/png', 'image/jpeg', 'application/pdf'] as const;
export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;

export const finStartEvidenceUpload = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      purpose: z.enum(EVIDENCE_PURPOSES),
      contentType: z.enum(EVIDENCE_FILE_TYPES),
      sizeBytes: z.number().int().min(1).max(EVIDENCE_MAX_BYTES),
      fileName: z.string().max(255).optional(),
    }),
  )
  .handler(
    async ({ data }): Promise<Result<{ fileId: string; uploadUrl: string }>> =>
      call((api) => api.POST('/api/v1/files/uploads', { body: data })) as Promise<
        Result<{ fileId: string; uploadUrl: string }>
      >,
  );

/**
 * Every write the finance pages can make. `idem` marks the routes that take an Idempotency-Key
 * (payouts, destinations, collections, adjustments); statement actions rely on version + hash.
 */
export const FINANCE_ACTIONS = {
  'run.create': { path: '/runs', idem: false },
  'statement.submit': { path: '/statements/:id/submit', idem: false },
  'statement.approve': { path: '/statements/:id/approve', idem: false },
  'statement.return': { path: '/statements/:id/return', idem: false },
  'statement.void': { path: '/statements/:id/void', idem: false },
  'payout.prepare': { path: '/payouts', idem: true },
  'payout.approve': { path: '/payouts/:id/approve', idem: true },
  'payout.reject': { path: '/payouts/:id/reject', idem: true },
  'payout.cancel': { path: '/payouts/:id/cancel', idem: true },
  'payout.markSent': { path: '/payouts/:id/mark-sent', idem: true },
  'payout.confirm': { path: '/payouts/:id/confirm', idem: true },
  'payout.reportFailed': { path: '/payouts/:id/report-failed', idem: true },
  'payout.reportUnknown': { path: '/payouts/:id/report-unknown', idem: true },
  'payout.execute': { path: '/payouts/:id/execute', idem: true },
  'payout.fee': { path: '/payouts/:id/fee', idem: true },
  'payout.cancelUnsent': { path: '/payouts/:id/cancel-unsent', idem: true },
  'payout.recheck': { path: '/payouts/:id/recheck', idem: true },
  'payout.notFoundPropose': { path: '/payouts/:id/not-found/propose', idem: true },
  'payout.notFoundApprove': { path: '/payouts/:id/not-found/approve', idem: true },
  'payout.returnPropose': { path: '/payouts/:id/return/propose', idem: true },
  'payout.returnApprove': { path: '/payouts/:id/return/approve', idem: true },
  'destination.propose': { path: '/destinations', idem: true },
  'destination.verify': { path: '/destinations/:id/verify', idem: true },
  'destination.reject': { path: '/destinations/:id/reject', idem: true },
  'destination.retire': { path: '/destinations/:id/retire', idem: true },
  'collection.record': { path: '/collections', idem: true },
  'collection.confirm': { path: '/collections/:id/confirm', idem: true },
  'collection.reject': { path: '/collections/:id/reject', idem: true },
  'adjustment.propose': { path: '/adjustments', idem: true, ledger: true },
  'adjustment.approve': { path: '/adjustments/:id/approve', idem: true, ledger: true },
  'adjustment.reject': { path: '/adjustments/:id/reject', idem: true, ledger: true },
  'officeCash.propose': { path: '/records', idem: true, root: '/api/v1/admin/office-cash' },
  'officeCash.confirm': {
    path: '/records/:id/confirm',
    idem: true,
    root: '/api/v1/admin/office-cash',
  },
  'officeCash.reject': {
    path: '/records/:id/reject',
    idem: true,
    root: '/api/v1/admin/office-cash',
  },
} as const;
export type FinanceAction = keyof typeof FINANCE_ACTIONS;
const ACTION_KEYS = Object.keys(FINANCE_ACTIONS) as [FinanceAction, ...FinanceAction[]];

type LooseClient = {
  POST: (
    path: string,
    init: { params: { header?: Record<string, string> }; body: unknown },
  ) => Promise<ApiResponse<Json>>;
};

export const finAct = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      action: z.enum(ACTION_KEYS),
      id: uuid.optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
      body: z.record(z.string(), z.unknown()).default({}),
    }),
  )
  .handler(async ({ data }): Promise<Result<Json>> => {
    const spec: { path: string; idem: boolean; ledger?: boolean; root?: string } =
      FINANCE_ACTIONS[data.action];
    if (spec.path.includes(':id') && !data.id) {
      return { ok: false, error: { code: 'VALIDATION_FAILED', message: 'An id is required.' } };
    }
    if (spec.idem && !data.idempotencyKey) {
      return {
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'An idempotency key is required.' },
      };
    }
    const root = spec.root ?? (spec.ledger ? '/api/v1/admin/ledger' : '/api/v1/admin/settlements');
    const path = `${root}${spec.path.replace(':id', data.id ?? '')}`;
    return call((api) =>
      (api as unknown as LooseClient).POST(path, {
        params: {
          ...(spec.idem && data.idempotencyKey
            ? { header: { 'Idempotency-Key': data.idempotencyKey } }
            : {}),
        },
        body: data.body,
      }),
    );
  });

const period = z.object({ marketId: uuid, from: z.iso.datetime(), to: z.iso.datetime() });

export const finFinancialPosition = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: uuid, asOf: z.iso.datetime() }))
  .handler(async ({ data }): Promise<Result<FinancialPosition>> =>
    call((api) =>
      api.GET('/api/v1/admin/accounting/ledger-reports/financial-position', {
        params: { query: data },
      }),
    ),
  );

export const finIncomeSummary = createServerFn({ method: 'GET' })
  .validator(period)
  .handler(async ({ data }): Promise<Result<IncomeSummary>> =>
    call((api) =>
      api.GET('/api/v1/admin/accounting/ledger-reports/income-summary', {
        params: { query: data },
      }),
    ),
  );

export const finMovements = createServerFn({ method: 'GET' })
  .validator(period)
  .handler(async ({ data }): Promise<Result<Movements>> =>
    call((api) =>
      api.GET('/api/v1/admin/accounting/ledger-reports/movements', { params: { query: data } }),
    ),
  );

export const finPayoutReport = createServerFn({ method: 'GET' })
  .validator(period)
  .handler(async ({ data }): Promise<Result<PayoutReport>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/reports/payouts', { params: { query: data } }),
    ),
  );

export const finInFlight = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: uuid }))
  .handler(async ({ data }): Promise<Result<InFlightReport>> =>
    call((api) =>
      api.GET('/api/v1/admin/settlements/reports/in-flight', { params: { query: data } }),
    ),
  );
