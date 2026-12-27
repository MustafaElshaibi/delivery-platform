import {
  type DocumentContent,
  type DocumentDesign,
  type DocumentFormat,
  type RenderInput,
} from './document.js';
import { renderDocx } from './docx.js';
import { renderPdf } from './pdf.js';
import { renderXlsx } from './xlsx.js';

export { keepOrder, rightToLeft } from './arabic.js';
export * from './document.js';
export { REPORT_NAMES, type ReportName } from './report-names.js';
export { imageSize } from './image.js';

const RENDERERS: Record<DocumentFormat, (input: RenderInput) => Promise<Buffer>> = {
  xlsx: renderXlsx,
  docx: renderDocx,
  pdf: renderPdf,
};

/** The report as a file of one format. */
export function renderDocument(
  format: DocumentFormat,
  content: DocumentContent,
  design: DocumentDesign,
  createdAt: Date,
): Promise<Buffer> {
  return RENDERERS[format]({ content, design, createdAt });
}
