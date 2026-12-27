import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { REPORT_LANGUAGES, reportQuestion } from '../lib/reports';
import { call } from './call';
import { askPreview } from './report-documents';

export type { ReportPreview } from './report-documents';

/** A report as it will be printed: its first lines (T-SETTLEMENT-010). */
export const reportPreview = createServerFn({ method: 'GET' })
  .validator(z.object({ question: reportQuestion, language: z.enum(REPORT_LANGUAGES) }))
  .handler(async ({ data }) => call((api) => askPreview(api, data.question, data.language)));
