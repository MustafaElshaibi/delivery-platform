import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Reading a catalogue file (T-CATALOG-007): UTF-8 CSV as Excel and other spreadsheets write it,
 * and amounts turned into integer minor units with string and BigInt arithmetic only.
 */

export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_DATA_ROWS = 2000;

export const IMPORT_COLUMNS = [
  'product_id',
  'variant_id',
  'category',
  'category_ar',
  'name',
  'name_ar',
  'description',
  'variant',
  'variant_ar',
  'price',
  'requires_prescription',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** Column headers of the file the system produces; both languages are accepted on upload. */
export const COLUMN_HEADERS: Record<'en' | 'ar', Record<ImportColumn, string>> = {
  en: {
    product_id: 'product_id',
    variant_id: 'variant_id',
    category: 'category',
    category_ar: 'category_ar',
    name: 'name',
    name_ar: 'name_ar',
    description: 'description',
    variant: 'variant',
    variant_ar: 'variant_ar',
    price: 'price',
    requires_prescription: 'requires_prescription',
  },
  ar: {
    product_id: 'معرّف المنتج',
    variant_id: 'معرّف الحجم',
    category: 'القسم',
    category_ar: 'القسم بالعربية',
    name: 'اسم المنتج',
    name_ar: 'اسم المنتج بالعربية',
    description: 'الوصف',
    variant: 'الحجم',
    variant_ar: 'الحجم بالعربية',
    price: 'السعر',
    requires_prescription: 'يحتاج وصفة طبية',
  },
};

export interface ImportRow {
  /** Row number as a spreadsheet shows it: the header is row 1. */
  row: number;
  /** Trimmed cell text; '' when the cell or the whole column is absent. */
  cells: Record<ImportColumn, string>;
}

export interface ImportFile {
  rows: ImportRow[];
  /** The header each known column has in this file (or its English name), for error messages. */
  headers: Record<ImportColumn, string>;
}

const fileError = (code: string, message: string, issue: string) =>
  new DomainError('INVALID_INPUT', code, message, [{ field: 'file', issue }]);

/** Marks a spreadsheet inserts around right-to-left text; invisible, and never part of a number. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function decodeImportText(bytes: Uint8Array): string {
  if (bytes.length === 0) throw fileError('IMPORT_EMPTY', 'The file is empty.', 'empty file');
  if (bytes.length > MAX_FILE_BYTES) {
    throw fileError(
      'IMPORT_TOO_LARGE',
      'The file is too large.',
      `at most ${MAX_FILE_BYTES / 1024} KB`,
    );
  }
  // A workbook (.xlsx is a zip, .xls an OLE file) is not a CSV file.
  if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) {
    throw fileError(
      'IMPORT_NOT_CSV',
      'This is a workbook, not a CSV file. Save it as "CSV UTF-8".',
      'workbook',
    );
  }
  let text: string;
  try {
    // The decoder drops a leading byte-order mark.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw fileError(
      'IMPORT_NOT_UTF8',
      'The file is not UTF-8. Save it as "CSV UTF-8".',
      'encoding',
    );
  }
  if (text.includes('\u0000')) {
    throw fileError('IMPORT_NOT_CSV', 'This is not a text CSV file.', 'binary content');
  }
  return text;
}

/** RFC 4180 records. A quote opens a quoted cell only at the start of the cell. */
export function parseDelimited(text: string, delimiter: string, maxRecords: number): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quoted = false;
  const endRecord = () => {
    record.push(cell);
    records.push(record);
    record = [];
    cell = '';
    if (records.length > maxRecords) {
      throw fileError(
        'IMPORT_TOO_MANY_ROWS',
        'The file has too many rows.',
        `at most ${MAX_DATA_ROWS} products and sizes`,
      );
    }
  };
  let atCellStart = true;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && atCellStart) {
      quoted = true;
      atCellStart = false;
    } else if (c === delimiter) {
      record.push(cell);
      cell = '';
      atCellStart = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
      atCellStart = true;
    } else {
      cell += c;
      atCellStart = false;
    }
  }
  if (quoted) {
    throw fileError(
      'IMPORT_BROKEN_QUOTES',
      'A quoted cell is never closed. Check the quotation marks.',
      'unclosed quote',
    );
  }
  if (cell !== '' || record.length > 0) endRecord();
  return records;
}

const normalizeHeader = (value: string) =>
  value.replace(DIRECTION_MARKS, '').normalize('NFC').trim().toLowerCase();

const HEADER_LOOKUP = new Map<string, ImportColumn>(
  IMPORT_COLUMNS.flatMap((column) =>
    [column, COLUMN_HEADERS.ar[column], COLUMN_HEADERS.en[column]].map(
      (header) => [normalizeHeader(header), column] as const,
    ),
  ),
);

/** Excel writes "," or ";" by the machine's locale, and a tab for tab-delimited text. */
function detectDelimiter(headerLine: string): string {
  const known = (delimiter: string) =>
    (parseDelimited(headerLine, delimiter, 1)[0] ?? []).filter((h) =>
      HEADER_LOOKUP.has(normalizeHeader(h)),
    ).length;
  let best = ',';
  for (const delimiter of [';', '\t']) if (known(delimiter) > known(best)) best = delimiter;
  return best;
}

export function readImportFile(bytes: Uint8Array): ImportFile {
  let text = decodeImportText(bytes);
  let delimiter: string | undefined;
  // Excel's own hint line, for example "sep=;". It is not a row of the sheet.
  const hint = /^sep=([,;\t])\r?\n/i.exec(text);
  if (hint) {
    delimiter = hint[1];
    text = text.slice(hint[0].length);
  }
  delimiter ??= detectDelimiter(/^[^\r\n]*/.exec(text)![0]);
  const [header = [], ...records] = parseDelimited(text, delimiter, MAX_DATA_ROWS + 1);

  const columns: (ImportColumn | null)[] = [];
  const headers = { ...COLUMN_HEADERS.en };
  const seen = new Set<ImportColumn>();
  header.forEach((raw, index) => {
    const name = normalizeHeader(raw);
    if (name === '') {
      // Spreadsheets leave empty columns behind; data under one is a mistake, not noise.
      if (records.some((r) => (r[index] ?? '').trim() !== '')) {
        throw fileError(
          'IMPORT_UNKNOWN_COLUMN',
          'A column with data has no title.',
          `column ${index + 1}`,
        );
      }
      columns.push(null);
      return;
    }
    const column = HEADER_LOOKUP.get(name);
    if (!column) {
      throw fileError(
        'IMPORT_UNKNOWN_COLUMN',
        `Unknown column "${raw.trim()}".`,
        raw.trim().slice(0, 50),
      );
    }
    if (seen.has(column)) {
      throw fileError(
        'IMPORT_DUPLICATE_COLUMN',
        `The column "${raw.trim()}" appears twice.`,
        raw.trim().slice(0, 50),
      );
    }
    seen.add(column);
    headers[column] = raw.trim();
    columns.push(column);
  });
  if (seen.size === 0) {
    throw fileError(
      'IMPORT_UNKNOWN_COLUMN',
      'The first row must hold the column titles of the template.',
      'no known column',
    );
  }

  const rows: ImportRow[] = [];
  records.forEach((record, index) => {
    if (record.every((c) => c.trim() === '')) return;
    const row = index + 2;
    if (record.slice(columns.length).some((c) => c.trim() !== '')) {
      throw fileError(
        'IMPORT_EXTRA_CELLS',
        `Row ${row} has more cells than the title row. Check separators and quotation marks.`,
        `row ${row}`,
      );
    }
    const cells = Object.fromEntries(IMPORT_COLUMNS.map((c) => [c, ''])) as Record<
      ImportColumn,
      string
    >;
    columns.forEach((column, i) => {
      if (column) cells[column] = unescapeFormula((record[i] ?? '').trim()).trim();
    });
    rows.push({ row, cells });
  });
  if (rows.length === 0) {
    throw fileError('IMPORT_EMPTY', 'The file has no rows under the titles.', 'no rows');
  }
  return { rows, headers };
}

/** Undoes the apostrophe the system puts before a cell that a spreadsheet would run as a formula. */
function unescapeFormula(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

export function stripDirectionMarks(value: string): string {
  return value.replace(DIRECTION_MARKS, '').trim();
}

export type AmountProblem =
  'INVALID_AMOUNT' | 'AMBIGUOUS_AMOUNT' | 'TOO_PRECISE' | 'AMOUNT_TOO_LARGE';

const MAX_MINOR = 1_000_000_000_000_000n;

/**
 * Text → minor units for a currency with `exponent` decimals, or why not. Nothing is rounded and
 * nothing is guessed: "1,500" may mean fifteen hundred or one and a half, so it is refused.
 */
export function parseAmount(input: string, exponent: number): bigint | AmountProblem {
  const text = stripDirectionMarks(input)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.');
  // "٬" is only ever a thousands separator; "," is one only when something else proves it.
  const match = /^(\d+|\d{1,3}(?:([,٬])\d{3}(?:\2\d{3})*))(?:\.(\d+))?$/.exec(text);
  if (!match) return 'INVALID_AMOUNT';
  const [, whole = '', separator, fraction] = match;
  if (separator === ',' && fraction === undefined && whole.split(',').length === 2) {
    return 'AMBIGUOUS_AMOUNT';
  }
  if (fraction !== undefined && fraction.length > exponent) return 'TOO_PRECISE';
  const digits = whole.replace(/[,٬]/g, '') + (fraction ?? '').padEnd(exponent, '0');
  if (digits.replace(/^0+/, '').length > 16) return 'AMOUNT_TOO_LARGE';
  const minor = BigInt(digits);
  return minor > MAX_MINOR ? 'AMOUNT_TOO_LARGE' : minor;
}
