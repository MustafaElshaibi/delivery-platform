import { createFileRoute } from '@tanstack/react-router';
import { describeError, messagesFor } from '../i18n/i18n';
import { z } from '../lib/zod';
import { failureFrom, NotAuthenticatedError, withApi } from '../server/api';

const question = z.object({
  orderId: z.uuid(),
  language: z.enum(['ar', 'en']),
  inline: z.stringbool().default(false),
});

/** The receipt of a delivered order as a PDF (T-ORDER-014). The API checks whose order it is. */
export const Route = createFileRoute('/api/receipts/$orderId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams);
        const asked = question.safeParse({ ...query, orderId: params.orderId });
        if (!asked.success) return new Response('Not found.', { status: 404 });
        const { orderId, language, inline } = asked.data;
        // Opened in a tab of its own: words a person can read, not the API's envelope.
        const refuse = (status: number, code: string, message: string) =>
          new Response(describeError(messagesFor(language), language, code, message), {
            status,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        try {
          return await withApi(async (api) => {
            const file = await api.GET('/api/v1/merchant/orders/{orderId}/receipt/file', {
              params: { path: { orderId }, query: { language, inline } },
              parseAs: 'stream',
            });
            if (!file.response.ok) {
              const { code, message } = failureFrom(file.error);
              return refuse(file.response.status, code, message);
            }
            return new Response(file.response.body, {
              headers: {
                'Content-Type': 'application/pdf',
                'Cache-Control': 'private, no-store',
                'Content-Disposition':
                  file.response.headers.get('Content-Disposition') ??
                  'attachment; filename="wassel-receipt.pdf"',
              },
            });
          });
        } catch (error) {
          return error instanceof NotAuthenticatedError
            ? refuse(401, 'UNAUTHENTICATED', 'Sign in again.')
            : refuse(502, 'UNKNOWN_ERROR', 'The receipt is unavailable.');
        }
      },
    },
  },
});
