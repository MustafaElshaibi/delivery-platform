import { createFileRoute } from '@tanstack/react-router';
import { failureFrom, NotAuthenticatedError, withApi } from '../server/api';
import { csvFailed, csvInvalid } from '../server/csv-response';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

const PERIOD_PATHS = {
  movements: '/api/v1/admin/accounting/ledger-reports/movements.csv',
  'income-summary': '/api/v1/admin/accounting/ledger-reports/income-summary.csv',
  payouts: '/api/v1/admin/settlements/reports/payouts.csv',
} as const;

/** Streams a finance CSV through the BFF; the API checks the permission and audits it. */
export const Route = createFileRoute('/api/finance-reports/csv')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const p = new URL(request.url).searchParams;
        const report = p.get('report') ?? '';
        const marketId = p.get('marketId') ?? '';
        const from = p.get('from') ?? '';
        const to = p.get('to') ?? '';
        const asOf = p.get('asOf') ?? '';
        const period = report in PERIOD_PATHS && ISO.test(from) && ISO.test(to);
        const instant = report === 'financial-position' && ISO.test(asOf);
        if (!UUID.test(marketId) || !(period || instant)) {
          return csvInvalid();
        }
        try {
          return await withApi(async (api) => {
            const result = instant
              ? await api.GET('/api/v1/admin/accounting/ledger-reports/financial-position.csv', {
                  params: { query: { marketId, asOf } },
                  parseAs: 'stream',
                })
              : await api.GET(PERIOD_PATHS[report as keyof typeof PERIOD_PATHS], {
                  params: { query: { marketId, from, to } },
                  parseAs: 'stream',
                });
            if (!result.response.ok) {
              const { code, message } = failureFrom(result.error);
              return csvFailed(result.response.status, code, message);
            }
            return new Response(result.response.body, {
              status: 200,
              headers: {
                'Content-Type': result.response.headers.get('Content-Type') ?? 'text/csv',
                'Content-Disposition': `attachment; filename="finance-${report}.csv"`,
              },
            });
          });
        } catch (error) {
          return error instanceof NotAuthenticatedError
            ? csvFailed(401, 'UNAUTHENTICATED', 'Sign in again.')
            : csvFailed(502, 'UNKNOWN_ERROR', 'The report is unavailable.');
        }
      },
    },
  },
});
