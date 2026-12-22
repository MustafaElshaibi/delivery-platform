import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { failureFrom, handleUnauthorized, NotAuthenticatedError, withApi } from './api';

export type AccountStatement = components['schemas']['AccountStatementResponse'];
export type PartyStatement = components['schemas']['PartyStatementResponse'];
export type BalanceReport = components['schemas']['BalanceReportResponse'];
export type SuspenseReport = components['schemas']['SuspenseResponse'];

const scope = {
  marketId: z.uuid(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
};
const range = { ...scope, from: z.iso.datetime(), to: z.iso.datetime() };
const page = {
  cursor: z.string().max(512).optional(),
  limit: z.number().int().min(1).max(500).optional(),
};

const input = z.discriminatedUnion('report', [
  z.object({
    report: z.literal('account'),
    ...range,
    ...page,
    accountId: z.uuid().optional(),
    code: z
      .string()
      .regex(/^[a-z_]{1,64}$/)
      .optional(),
    ownerId: z.uuid().optional(),
  }),
  z.object({ report: z.literal('merchant'), ...range, partyId: z.uuid() }),
  z.object({ report: z.literal('courier'), ...range, partyId: z.uuid() }),
  z.object({
    report: z.enum(['custody', 'receivables', 'payables']),
    ...scope,
    ...page,
    asOf: z.iso.datetime(),
    ownerId: z.uuid().optional(),
    ownerType: z.enum(['MERCHANT', 'COURIER', 'CUSTOMER']).optional(),
    includeZero: z.boolean().optional(),
  }),
  z.object({ report: z.literal('suspense'), ...range, ...page }),
]);
export type LedgerReportInput = z.infer<typeof input>;

export const ledgerReport = createServerFn({ method: 'GET' })
  .validator(input)
  .handler(async ({ data }) => {
    try {
      return await withApi(async (api) => {
        let res;
        if (data.report === 'account') {
          const { report: _r, ...query } = data;
          res = await api.GET('/api/v1/admin/accounting/ledger-reports/account-statement', {
            params: { query },
          });
        } else if (data.report === 'merchant') {
          const { report: _r, partyId, ...query } = data;
          res = await api.GET(
            '/api/v1/admin/accounting/ledger-reports/merchants/{merchantId}/statement',
            {
              params: { path: { merchantId: partyId }, query },
            },
          );
        } else if (data.report === 'courier') {
          const { report: _r, partyId, ...query } = data;
          res = await api.GET(
            '/api/v1/admin/accounting/ledger-reports/couriers/{courierId}/statement',
            {
              params: { path: { courierId: partyId }, query },
            },
          );
        } else if (data.report === 'suspense') {
          const { report: _r, ...query } = data;
          res = await api.GET('/api/v1/admin/accounting/ledger-reports/suspense', {
            params: { query },
          });
        } else {
          const { report: kind, ...query } = data;
          res = await api.GET('/api/v1/admin/accounting/ledger-reports/balances/{kind}', {
            params: { path: { kind }, query },
          });
        }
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
  });
