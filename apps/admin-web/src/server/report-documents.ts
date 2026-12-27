import type { components } from '@dp/api-client';
import type { ReportFormat, ReportLanguage, ReportQuestion } from '../lib/reports';
import type { withApi } from './api';

type Api = Parameters<Parameters<typeof withApi>[0]>[0];
export type ReportPreview = components['schemas']['ReportPreviewDto'];

const LEDGER = '/api/v1/admin/accounting/report-documents/{report}' as const;

/** What the ledger is asked: everything but the report's name, which is in the path. */
function ledgerAsk(question: ReportQuestion) {
  switch (question.report) {
    case 'payouts':
    case 'in-flight':
    case 'settlement-statement':
    case 'cash-reconciliation':
    case 'insights-sales':
    case 'insights-delivery':
      return null;
    default: {
      const { report, ...query } = question;
      return { report, query };
    }
  }
}

/** The first lines of a report in its design. */
export function askPreview(api: Api, question: ReportQuestion, language: ReportLanguage) {
  const ledger = ledgerAsk(question);
  if (ledger) {
    const { report, query } = ledger;
    return api.GET(LEDGER, { params: { path: { report }, query: { ...query, language } } });
  }
  switch (question.report) {
    case 'payouts': {
      const { marketId, from, to } = question;
      return api.GET('/api/v1/admin/settlements/reports/payouts/document', {
        params: { query: { marketId, from, to, language } },
      });
    }
    case 'in-flight':
      return api.GET('/api/v1/admin/settlements/reports/in-flight/document', {
        params: { query: { marketId: question.marketId, language } },
      });
    case 'settlement-statement':
      return api.GET('/api/v1/admin/settlements/statements/{statementId}/document', {
        params: { path: { statementId: question.statementId }, query: { language } },
      });
    case 'cash-reconciliation':
      return api.GET('/api/v1/admin/cash-reconciliation/document', {
        params: { query: { marketId: question.marketId, language } },
      });
    case 'insights-sales': {
      const { report: _report, ...query } = question;
      return api.GET('/api/v1/admin/insights/sales/document', {
        params: { query: { ...query, language } },
      });
    }
    case 'insights-delivery': {
      const { report: _report, ...query } = question;
      return api.GET('/api/v1/admin/insights/delivery/document', {
        params: { query: { ...query, language } },
      });
    }
    default:
      throw new Error(`Unknown report ${question.report}`);
  }
}

/** The whole report as a file, streamed as it comes. */
export function askFile(
  api: Api,
  question: ReportQuestion,
  file: { language: ReportLanguage; format: ReportFormat; inline: boolean },
) {
  const parseAs = 'stream' as const;
  const ledger = ledgerAsk(question);
  if (ledger) {
    const { report, query } = ledger;
    return api.GET(`${LEDGER}/file`, {
      params: { path: { report }, query: { ...query, ...file } },
      parseAs,
    });
  }
  switch (question.report) {
    case 'payouts': {
      const { marketId, from, to } = question;
      return api.GET('/api/v1/admin/settlements/reports/payouts/document/file', {
        params: { query: { marketId, from, to, ...file } },
        parseAs,
      });
    }
    case 'in-flight':
      return api.GET('/api/v1/admin/settlements/reports/in-flight/document/file', {
        params: { query: { marketId: question.marketId, ...file } },
        parseAs,
      });
    case 'settlement-statement':
      return api.GET('/api/v1/admin/settlements/statements/{statementId}/document/file', {
        params: { path: { statementId: question.statementId }, query: file },
        parseAs,
      });
    case 'cash-reconciliation':
      return api.GET('/api/v1/admin/cash-reconciliation/document/file', {
        params: { query: { marketId: question.marketId, ...file } },
        parseAs,
      });
    case 'insights-sales': {
      const { report: _report, ...query } = question;
      return api.GET('/api/v1/admin/insights/sales/document/file', {
        params: { query: { ...query, ...file } },
        parseAs,
      });
    }
    case 'insights-delivery': {
      const { report: _report, ...query } = question;
      return api.GET('/api/v1/admin/insights/delivery/document/file', {
        params: { query: { ...query, ...file } },
        parseAs,
      });
    }
    default:
      throw new Error(`Unknown report ${question.report}`);
  }
}
