import type { components } from '@dp/api-client';
import { createFileRoute } from '@tanstack/react-router';
import { REPORT_FORMATS, REPORT_LANGUAGES } from '../lib/reports';
import { z } from '../lib/zod';
import { failureFrom, NotAuthenticatedError, withApi } from '../server/api';
import { csvFailed, csvInvalid } from '../server/csv-response';

type SampleBody = components['schemas']['ReportSampleFileDto'];

const body = z.object({
  report: z.string().max(40),
  language: z.enum(REPORT_LANGUAGES),
  format: z.enum(REPORT_FORMATS),
  design: z.record(z.string(), z.unknown()),
});

/** A sample file in a design that is not saved yet. POST: the design is too long for a URL. */
export const Route = createFileRoute('/api/reports/sample')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const asked = body.safeParse(await request.json().catch(() => null));
        if (!asked.success) return csvInvalid();
        try {
          return await withApi(async (api) => {
            const result = await api.POST('/api/v1/admin/report-design/sample/file', {
              body: asked.data as SampleBody,
              parseAs: 'stream',
            });
            if (!result.response.ok) {
              const { code, message } = failureFrom(result.error);
              return csvFailed(result.response.status, code, message);
            }
            return new Response(result.response.body, {
              headers: {
                'Content-Type':
                  result.response.headers.get('Content-Type') ?? 'application/octet-stream',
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
