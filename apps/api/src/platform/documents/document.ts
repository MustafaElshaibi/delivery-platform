/**
 * A report as a document (T-SETTLEMENT-010): one description of what a report shows, drawn on screen and
 * written as Excel, Word and PDF, so the figures are the same everywhere. Pure data: no NestJS.
 */

export const DOCUMENT_LANGUAGES = ['ar', 'en'] as const;
export type DocumentLanguage = (typeof DOCUMENT_LANGUAGES)[number];

export const DOCUMENT_FORMATS = ['xlsx', 'docx', 'pdf'] as const;
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

/**
 * What a value is. `money` is an exact decimal ("-1234.50"), `count` a whole number, `instant` an
 * ISO instant, `day` a calendar day (YYYY-MM-DD), `code` an identifier that is never translated.
 */
export type ValueKind = 'text' | 'code' | 'money' | 'count' | 'instant' | 'day';

export interface DocumentFact {
  label: string;
  value: string;
  kind: ValueKind;
}

export interface DocumentColumn {
  /** Stable name, for the design's choice of columns. */
  key: string;
  label: string;
  kind: ValueKind;
  /** May be left out by the design: it explains a line and carries no figure. */
  optional?: boolean;
}

/** `detail` explains the row above it; `total` closes a table. */
export type RowRole = 'line' | 'detail' | 'total';

export interface DocumentRow {
  role: RowRole;
  cells: (string | null)[];
}

export interface DocumentTable {
  title: string | null;
  columns: DocumentColumn[];
  rows: DocumentRow[];
  /** Said in place of the rows when there are none. */
  empty: string;
  /** The report has more lines than these (a preview shows its first ones). */
  more?: boolean;
}

export interface DocumentContent {
  language: DocumentLanguage;
  title: string;
  /** A line of the design's own under the title. */
  note: string | null;
  /** What the figures cover: market, currency, period, whose account. */
  facts: DocumentFact[];
  /** What the reader must know before using the figures (not approved, out of balance). */
  warnings: string[];
  tables: DocumentTable[];
}

export interface DocumentImage {
  bytes: Uint8Array;
  type: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
}

export interface DocumentDesign {
  logo: DocumentImage | null;
  logoPosition: 'START' | 'CENTER' | 'END';
  companyName: string | null;
  /** Address, tax number, contact: one line each, already in the document's language. */
  companyLines: string[];
  headerText: string | null;
  footerText: string | null;
  /** #RRGGBB */
  accentColor: string;
  paper: 'A4' | 'LETTER';
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  textSize: 'SMALL' | 'NORMAL' | 'LARGE';
  pageNumbers: boolean;
  /** "Printed … by …", or null when the design leaves it out. */
  printedLine: string | null;
  /** Who signs, under a line each. */
  signatures: string[];
}

export interface RenderInput {
  content: DocumentContent;
  design: DocumentDesign;
  createdAt: Date;
}

export const FORMAT_TYPES: Record<DocumentFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
};

/** Page sizes in points, upright. */
export const PAPER = { A4: [595.28, 841.89], LETTER: [612, 792] } as const;

export function isNumeric(kind: ValueKind): boolean {
  return kind === 'money' || kind === 'count';
}

/** "-1234567.50" → "-1,234,567.50": exact text in, exact text out. */
export function groupDigits(decimal: string): string {
  const [whole = '', fraction] = decimal.replace('-', '').split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${decimal.startsWith('-') ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/** A value as a person reads it. Instants are UTC, as every report's period is. */
export function displayValue(value: string | null, kind: ValueKind): string {
  if (value === null || value === '') return '';
  if (isNumeric(kind)) return groupDigits(value);
  // A total writes its name in the first column, which may be one of dates.
  if (kind === 'instant' && /^\d{4}-/.test(value)) return value.slice(0, 16).replace('T', ' ');
  return value;
}

/** The document without the columns its design leaves out. Only `optional` columns can go. */
export function withoutColumns(content: DocumentContent, hidden: readonly string[]) {
  if (hidden.length === 0) return content;
  const tables = content.tables.map((table) => {
    const kept = table.columns.map((c) => !(c.optional && hidden.includes(c.key)));
    return {
      ...table,
      columns: table.columns.filter((_, i) => kept[i]),
      rows: table.rows.map((r) => ({ ...r, cells: r.cells.filter((_, i) => kept[i]) })),
    };
  });
  return { ...content, tables };
}

export function rowCount(content: DocumentContent): number {
  return content.tables.reduce((n, t) => n + t.rows.length, 0);
}

/** Lets other requests run between slices of a long file. */
export const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));
export const SLICE = 250;
