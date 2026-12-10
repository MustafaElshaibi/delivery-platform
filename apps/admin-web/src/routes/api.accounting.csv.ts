import { createFileRoute } from '@tanstack/react-router';
import { withApi } from '../server/api';

export const Route = createFileRoute('/api/accounting/csv')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const source = new URL(request.url);
        const marketId = source.searchParams.get('marketId') ?? '';
        const currency = source.searchParams.get('currency') ?? '';
        const from = source.searchParams.get('from') ?? '';
        const to = source.searchParams.get('to') ?? '';
        if (!/^[0-9a-f-]{36}$/i.test(marketId) || !/^[A-Z]{3}$/.test(currency) || !from || !to) {
          return new Response('Invalid report range', { status: 400 });
        }
        try {
          return await withApi(async (api) => {
            const result = await api.GET('/api/v1/admin/accounting/general-ledger.csv', {
              params: { query: { marketId, currency, from, to } },
              parseAs: 'stream',
            });
            if (!result.response.ok) {
              return new Response('Report unavailable', { status: result.response.status });
            }
            return new Response(result.response.body, {
              status: result.response.status,
              headers: {
                'Content-Type': result.response.headers.get('Content-Type') ?? 'text/csv',
                'Content-Disposition': 'attachment; filename="general-ledger.csv"',
              },
            });
          });
        } catch {
          return new Response('Authentication required', { status: 401 });
        }
      },
    },
  },
});
