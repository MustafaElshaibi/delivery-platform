import { createFileRoute } from '@tanstack/react-router';
import { failureFrom, NotAuthenticatedError, withApi } from '../server/api';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

/** A failure in the API's envelope shape, so the page can name it. */
const failed = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });
const invalid = () => failed(400, 'VALIDATION_ERROR', 'Invalid report parameters.');

export const Route = createFileRoute('/api/ledger-reports/csv')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const p = new URL(request.url).searchParams;
        const report = p.get('report') ?? '';
        const marketId = p.get('marketId') ?? '';
        const from = p.get('from') ?? '';
        const to = p.get('to') ?? '';
        const asOf = p.get('asOf') ?? '';
        const partyId = p.get('partyId') ?? '';
        const accountId = p.get('accountId') ?? undefined;
        const code = p.get('code') ?? undefined;
        const ownerId = p.get('ownerId') ?? undefined;
        const ownerType = (p.get('ownerType') ?? undefined) as
          'MERCHANT' | 'COURIER' | 'CUSTOMER' | undefined;
        const includeZero = p.get('includeZero') === 'true';
        const rangeOk = ISO.test(from) && ISO.test(to);
        if (
          !UUID.test(marketId) ||
          (ownerId !== undefined && !UUID.test(ownerId)) ||
          (ownerType !== undefined && !/^(MERCHANT|COURIER|CUSTOMER)$/.test(ownerType))
        ) {
          return invalid();
        }
        try {
          return await withApi(async (api) => {
            const query = { marketId, from, to };
            let result;
            if (report === 'account' && rangeOk && (accountId ?? code)) {
              result = await api.GET(
                '/api/v1/admin/accounting/ledger-reports/account-statement.csv',
                { params: { query: { ...query, accountId, code, ownerId } }, parseAs: 'stream' },
              );
            } else if (
              (report === 'merchant' || report === 'courier') &&
              rangeOk &&
              UUID.test(partyId)
            ) {
              result =
                report === 'merchant'
                  ? await api.GET(
                      '/api/v1/admin/accounting/ledger-reports/merchants/{merchantId}/statement.csv',
                      { params: { path: { merchantId: partyId }, query }, parseAs: 'stream' },
                    )
                  : await api.GET(
                      '/api/v1/admin/accounting/ledger-reports/couriers/{courierId}/statement.csv',
                      { params: { path: { courierId: partyId }, query }, parseAs: 'stream' },
                    );
            } else if (report === 'suspense' && rangeOk) {
              result = await api.GET('/api/v1/admin/accounting/ledger-reports/suspense.csv', {
                params: { query },
                parseAs: 'stream',
              });
            } else if (
              (report === 'custody' || report === 'receivables' || report === 'payables') &&
              ISO.test(asOf)
            ) {
              result = await api.GET(
                '/api/v1/admin/accounting/ledger-reports/balances/{kind}/export.csv',
                {
                  params: {
                    path: { kind: report },
                    query: { marketId, asOf, ownerId, ownerType, includeZero },
                  },
                  parseAs: 'stream',
                },
              );
            } else {
              return invalid();
            }
            if (!result.response.ok) {
              const { code, message } = failureFrom(result.error);
              return failed(result.response.status, code, message);
            }
            return new Response(result.response.body, {
              status: 200,
              headers: {
                'Content-Type': result.response.headers.get('Content-Type') ?? 'text/csv',
                'Content-Disposition': `attachment; filename="ledger-${report}.csv"`,
              },
            });
          });
        } catch (error) {
          return error instanceof NotAuthenticatedError
            ? failed(401, 'UNAUTHENTICATED', 'Sign in again.')
            : failed(502, 'UNKNOWN_ERROR', 'The report is unavailable.');
        }
      },
    },
  },
});
