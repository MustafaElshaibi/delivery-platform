import type { components } from '@dp/api-client';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { REPORT_LANGUAGES } from '../lib/reports';
import { call } from './call';

/** The design of reports (T-SETTLEMENT-010). The API asks for `branding.manage` and checks each value. */
export type ReportOptionsRow = components['schemas']['ReportOptionsDto'];

export const designableReports = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/report-design/reports')),
);

type SampleBody = components['schemas']['ReportSampleDto'];

/** A report with made-up figures in the design being edited. */
export const sampleReport = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      report: z.string().max(40),
      language: z.enum(REPORT_LANGUAGES),
      // Checked by the API, like every policy value.
      design: z.record(z.string(), z.json()),
    }),
  )
  .handler(async ({ data }) =>
    call((api) =>
      api.POST('/api/v1/admin/report-design/sample', {
        body: {
          report: data.report as SampleBody['report'],
          language: data.language,
          design: data.design,
        },
      }),
    ),
  );
