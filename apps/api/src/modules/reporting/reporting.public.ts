/** Public contract of the reporting module (AGENTS.md §2). */
export { LineBudget } from './application/line-budget.js';
export {
  type ReportBuilder,
  ReportDocuments,
  type ReportFileRequest,
} from './application/report-documents.service.js';
export { ReportPage } from './application/report-page.js';
export {
  REPORT_FILE_OK,
  REPORT_FILE_TYPES,
  ReceiptFileQuery,
  ReportFileQuery,
  ReportLanguageQuery,
  ReportPreviewDto,
} from './presentation/report-document.dto.js';
export { ReportingModule } from './reporting.module.js';
export {
  DOCUMENT_LANGUAGES,
  type DocumentColumn,
  type DocumentContent,
  type DocumentFact,
  type DocumentLanguage,
  type DocumentRow,
  type DocumentTable,
  type ReportName,
} from '../../platform/documents/index.js';
