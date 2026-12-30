import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { pdfTexts } from '../../../test/helpers/pdf-texts.js';
import { unzip } from '../../../test/helpers/unzip.js';
import { directionOf, joinLetters, keepOrder, rightToLeft, visualLine } from './arabic.js';
import { decodePng } from './image.js';
import {
  displayValue,
  type DocumentContent,
  type DocumentDesign,
  groupDigits,
  imageSize,
  renderDocument,
  withoutColumns,
} from './index.js';
import { zip } from './zip.js';

const AT = new Date('2026-12-26T20:19:00Z');
const points = (text: string) => Array.from(text, (c) => c.codePointAt(0)!);
const glyphs = (text: string, direction: 'rtl' | 'ltr') =>
  visualLine(text, direction)
    .map((c) => c.text)
    .join('');

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), out.length - 4);
  return out;
};
/** A picture of one row: a red pixel, then a see-through one. */
function smallPng(): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(2, 0);
  head.writeUInt32BE(1, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.from([0, 255, 0, 0, 255, 0, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(row)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const design: DocumentDesign = {
  logo: { bytes: smallPng(), type: 'image/png', width: 2, height: 1 },
  logoPosition: 'START',
  companyName: 'Wassel & Sons',
  companyLines: ['Aden'],
  headerText: null,
  footerText: 'Thank you',
  accentColor: '#B45309',
  paper: 'A4',
  orientation: 'PORTRAIT',
  textSize: 'NORMAL',
  pageNumbers: true,
  printedLine: 'Printed 2026-12-26',
  signatures: ['Accountant'],
};
const content = (language: 'ar' | 'en', lines = 3): DocumentContent => ({
  language,
  title: language === 'ar' ? 'كشف حساب' : 'Account statement',
  note: null,
  facts: [{ label: 'Market', value: 'aden-yer', kind: 'code' }],
  warnings: ['Draft, not approved by an accountant'],
  tables: [
    {
      title: null,
      columns: [
        { key: 'name', label: 'Name', kind: 'text' },
        { key: 'code', label: 'Code', kind: 'code', optional: true },
        { key: 'at', label: 'At', kind: 'instant' },
        { key: 'amount', label: 'Amount', kind: 'money' },
      ],
      rows: [
        ...Array.from({ length: lines }, (_, i) => ({
          role: 'line' as const,
          cells: [`=1+${i} <b>`, `C${i}`, '2026-12-26T20:19:00Z', '-1234567.50'],
        })),
        { role: 'total', cells: ['Total', null, 'Sum', '9007199254740993.50'] },
      ],
      empty: 'Nothing',
    },
  ],
});
const render = (format: 'xlsx' | 'docx' | 'pdf', language: 'ar' | 'en', lines?: number) =>
  renderDocument(format, content(language, lines), design, AT);

describe('values on paper (T-SETTLEMENT-010)', () => {
  it('groups digits without passing through a number', () => {
    expect(groupDigits('-1234567.50')).toBe('-1,234,567.50');
    expect(groupDigits('9007199254740993')).toBe('9,007,199,254,740,993');
    expect(groupDigits('0.05')).toBe('0.05');
    expect(displayValue('2026-12-26T20:19:55Z', 'instant')).toBe('2026-12-26 20:19');
    expect(displayValue('Total', 'instant')).toBe('Total');
    expect(displayValue(null, 'money')).toBe('');
  });

  it('leaves out only columns that may go, with their cells', () => {
    const left = withoutColumns(content('en'), ['code', 'amount']).tables[0]!;
    expect(left.columns.map((c) => c.key)).toEqual(['name', 'at', 'amount']);
    expect(left.rows[0]!.cells).toHaveLength(3);
  });
});

describe('Arabic lines', () => {
  it('joins letters by their neighbours, and lam with alef', () => {
    // seen (start), lam-alef (end), meem (alone)
    expect(joinLetters(points('سلام')).map((c) => c.glyph)).toEqual([0xfeb3, 0xfefc, 0xfee1]);
  });

  it('puts words from right to left and keeps numbers and Latin words as written', () => {
    expect(glyphs('رقم 125.50 ريال', 'rtl')).toBe('لاير 125.50 مقر');
    expect(glyphs('مطعم Aden Grill', 'rtl')).toBe('Aden Grill معطم');
    expect(glyphs('Order for سلمى', 'ltr')).toBe('Order for ىملس');
    // A period begins with a date, and still reads from right to left: the first day first.
    const period = rightToLeft(`${keepOrder('2026-11-29')} إلى ${keepOrder('2026-12-28')}`);
    expect(directionOf(period, 'ltr')).toBe('rtl');
    expect(glyphs(period, directionOf(period, 'ltr')).replace(/[\u200e\u200f]/g, '')).toBe(
      '2026-12-28 ىلإ 2026-11-29',
    );
    // Brackets turn with the line.
    expect(
      visualLine('(دائن)', 'rtl')
        .map((c) => String.fromCodePoint(c.glyph))
        .at(0),
    ).toBe('(');
  });
});

describe('files', () => {
  it('a zip gives back what went in', () => {
    const file = zip(
      [
        { name: 'a.txt', data: 'مرحبا' },
        { name: 'b/c.bin', data: new Uint8Array([0, 1, 2]) },
      ],
      AT,
    );
    const back = unzip(file);
    expect(back.get('a.txt')!.toString('utf8')).toBe('مرحبا');
    expect([...back.get('b/c.bin')!]).toEqual([0, 1, 2]);
  });

  it('reads the size and the pixels of a picture', () => {
    expect(imageSize(smallPng())).toEqual({ type: 'image/png', width: 2, height: 1 });
    expect(imageSize(Buffer.from('RIFF....WEBP'))).toBeNull();
    const pixels = decodePng(smallPng());
    expect([...pixels.rgb]).toEqual([255, 0, 0, 0, 0, 0]);
    expect([...pixels.alpha!]).toEqual([255, 0]);
  });

  it('Excel: figures are numbers, long ones stay exact, and no text becomes a formula', async () => {
    const parts = unzip(await render('xlsx', 'ar'));
    const sheet = parts.get('xl/worksheets/sheet1.xml')!.toString('utf8');
    expect(sheet).toContain('rightToLeft="1"');
    expect(sheet).toContain('<v>-1234567.50</v>');
    expect(sheet).toContain('9,007,199,254,740,993.50');
    expect(sheet).toContain('=1+0 &lt;b&gt;');
    expect(sheet).not.toContain('<f>');
    // A word in a column of dates stays a word: "NaN" would make the file unreadable.
    expect(sheet).toContain('>Sum</t>');
    expect(sheet).not.toContain('NaN');
    expect([...parts.keys()].some((name) => name.startsWith('xl/media/'))).toBe(true);
    const english = unzip(await render('xlsx', 'en')).get('xl/worksheets/sheet1.xml')!;
    expect(english.toString('utf8')).not.toContain('rightToLeft');
  });

  it('Word: the same figures, right to left in Arabic, header row repeated', async () => {
    const parts = unzip(await render('docx', 'ar'));
    const body = parts.get('word/document.xml')!.toString('utf8');
    expect(body).toContain('<w:bidi/>');
    expect(body).toContain('<w:bidiVisual/>');
    expect(body).toContain('<w:tblHeader/>');
    expect(body).toContain('-1,234,567.50');
    expect(body).toContain('كشف حساب');
    expect(body).toContain('=1+0 &lt;b&gt;');
  });

  it('PDF: every page of a long report, with its own fonts and searchable text', async () => {
    const file = await render('pdf', 'en', 200);
    const text = file.toString('latin1');
    expect(text.startsWith('%PDF-1.7')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text.match(/\/Type ?\/Page\b/g)!.length).toBeGreaterThan(3);
    expect(text).toContain('/ToUnicode');
    expect(text).toContain('/FontFile2');
    // Every compressed part opens.
    const streams = [...text.matchAll(/\/FlateDecode[^]*?stream\r?\n/g)];
    expect(streams.length).toBeGreaterThan(3);
    const first = streams[0]!;
    const from = first.index + first[0].length;
    const to = text.indexOf('endstream', from);
    expect(() => inflateSync(file.subarray(from, to))).not.toThrow();
  });
});

describe('what a real report showed wrong (T-SETTLEMENT-010)', () => {
  const titled = async (title: string) => {
    const parts = unzip(await renderDocument('xlsx', { ...content('en'), title }, design, AT));
    return /<sheet name="([^"]*)"/.exec(parts.get('xl/workbook.xml')!.toString('utf8'))![1];
  };

  it('Excel: a title of any kind still gives a sheet name Excel accepts', async () => {
    expect(await titled("'Trial' [balance]: of the whole month")).toBe(
      "Trial'  balance   of the whole",
    );
    expect(await titled("''")).toBe('Report');
    expect(await titled('History')).toBe('Report');
    // The thirty-first character is an apostrophe.
    expect(await titled(`${'a'.repeat(30)}'b`)).toBe('a'.repeat(30));
  });

  it('Excel: a text that looks like an escaped character is kept as written', async () => {
    const written = content('en');
    written.tables[0]!.rows[0]!.cells[0] = 'Shop _x0041_x0042_';
    const parts = unzip(await renderDocument('xlsx', written, design, AT));
    expect(parts.get('xl/worksheets/sheet1.xml')!.toString('utf8')).toContain(
      '>Shop _x005F_x0041_x005F_x0042_<',
    );
  });

  /** Many wide figures, as a reconciliation in a small currency has. */
  const crowded = (): DocumentContent => {
    const columns = Array.from({ length: 9 }, (_, i) => ({
      key: `c${i}`,
      label: 'Transactions',
      kind: 'money' as const,
    }));
    const figure = (i: number) => `900719925474099${i}.11`;
    return {
      ...content('en'),
      tables: [
        {
          title: null,
          columns,
          rows: [{ role: 'total', cells: columns.map((_, i) => figure(i)) }],
          empty: 'Nothing',
        },
      ],
    };
  };
  const figures = crowded().tables[0]!.rows[0]!.cells.map((c) => groupDigits(c!));

  it('PDF: no figure and no column title is cut in two', async () => {
    const drawn = pdfTexts(await renderDocument('pdf', crowded(), design, AT));
    for (const figure of figures) expect(drawn).toContain(figure);
    expect(drawn.filter((text) => text === 'Transactions')).toHaveLength(9);
  });

  it('Word: every column is wide enough for its longest figure', async () => {
    const parts = unzip(await renderDocument('docx', crowded(), design, AT));
    const body = parts.get('word/document.xml')!.toString('utf8');
    const grids = body.split('<w:tblGrid>').map((part) => part.split('</w:tblGrid>')[0]!);
    const widths = grids
      .map((grid) => [...grid.matchAll(/w:w="(\d+)"/g)].map((m) => Number(m[1])))
      .find((grid) => grid.length === 9)!;
    const run = body.split('<w:r>').find((r) => r.includes(figures[0]!))!;
    const size = Number(/<w:sz w:val="(\d+)"\/>/.exec(run)![1]);
    // Arial: a digit is 0.556 of the text size wide, a comma or point half that.
    const needed = Array.from(figures[0]!, (c) => (/\d/.test(c) ? 0.556 : 0.278));
    const twips = needed.reduce((a, b) => a + b, 0) * size * 10 + 160;
    expect(widths).toHaveLength(9);
    for (const width of widths) expect(width).toBeGreaterThanOrEqual(twips);
  });
});
