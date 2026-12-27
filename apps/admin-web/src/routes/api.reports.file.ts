import { createFileRoute } from '@tanstack/react-router';
import { describeError } from '../i18n/i18n';
import { ar } from '../i18n/messages.ar';
import { en } from '../i18n/messages.en';
import { REPORT_FORMATS, REPORT_LANGUAGES, reportQuestion } from '../lib/reports';
import { z } from '../lib/zod';
import { failureFrom, NotAuthenticatedError, withApi } from '../server/api';
import { csvFailed, csvInvalid } from '../server/csv-response';
import { askFile } from '../server/report-documents';

const fileQuery = z.object({
  format: z.enum(REPORT_FORMATS),
  language: z.enum(REPORT_LANGUAGES),
  inline: z.stringbool().optional(),
});

/** Refused in a tab opened to print: words a person can read, not the API's envelope. */
function refusal(inline: boolean, language: 'ar' | 'en') {
  return (status: number, failure: { code: string; message: string }) =>
    inline
      ? new Response(describeError(language === 'ar' ? ar : en, language, failure), {
          status,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      : csvFailed(status, failure.code, failure.message);
}

/** A report as an Excel, Word or PDF file (T-SETTLEMENT-010). The API checks and audits every one. */
export const Route = createFileRoute('/api/reports/file')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const params = Object.fromEntries(new URL(request.url).searchParams);
        const question = reportQuestion.safeParse(params);
        const file = fileQuery.safeParse(params);
        if (!question.success || !file.success) return csvInvalid();
        const { format, language, inline = false } = file.data;
        const refuse = refusal(inline, language);
        try {
          return await withApi(async (api) => {
            const result = await askFile(api, question.data, { format, language, inline });
            if (!result.response.ok) {
              return refuse(result.response.status, failureFrom(result.error));
            }
            const { headers } = result.response;
            return new Response(result.response.body, {
              status: 200,
              headers: {
                'Content-Type': headers.get('Content-Type') ?? 'application/octet-stream',
                'Content-Disposition':
                  headers.get('Content-Disposition') ?? `attachment; filename="report.${format}"`,
              },
            });
          });
        } catch (error) {
          return error instanceof NotAuthenticatedError
            ? refuse(401, { code: 'UNAUTHENTICATED', message: 'Sign in again.' })
            : refuse(502, { code: 'UNKNOWN_ERROR', message: 'The report is unavailable.' });
        }
      },
    },
  },
});
