import { createFileRoute } from '@tanstack/react-router';
import { withApi } from '../server/api';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Streams a statement's lines as CSV for Finance (audited by the API). */
export const Route = createFileRoute('/api/settlement-lines/csv')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const statementId = new URL(request.url).searchParams.get('statementId') ?? '';
        if (!UUID.test(statementId)) return new Response('Invalid statement', { status: 400 });
        try {
          return await withApi(async (api) => {
            const result = await api.GET(
              '/api/v1/admin/settlements/statements/{statementId}/lines.csv',
              {
                params: { path: { statementId } },
                parseAs: 'stream',
              },
            );
            if (!result.response.ok) {
              return new Response('Export unavailable', { status: result.response.status });
            }
            return new Response(result.response.body, {
              status: 200,
              headers: {
                'Content-Type': result.response.headers.get('Content-Type') ?? 'text/csv',
                'Content-Disposition': `attachment; filename="statement-${statementId}.csv"`,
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
