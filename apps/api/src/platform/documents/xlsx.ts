import {
  breathe,
  displayValue,
  type DocumentRow,
  type DocumentTable,
  PAPER,
  type RenderInput,
  SLICE,
  type ValueKind,
} from './document.js';
import { fitInside } from './image.js';
import {
  contentTypes,
  coreProperties,
  DRAWING,
  imageExtension,
  OFFICE,
  relationships,
  XML_HEAD,
  xmlText,
} from './xml.js';
import { zip } from './zip.js';

const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const PART = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
/** Pixels to EMU, the drawing unit of Office files. */
const EMU = 9525;

/** Cell looks, by their place in `cellXfs` (styles.xml). */
const LOOK = {
  plain: 0,
  title: 1,
  company: 2,
  muted: 3,
  head: 4,
  headEnd: 5,
  text: 6,
  money0: 7,
  money2: 8,
  money3: 9,
  count: 10,
  instant: 11,
  day: 12,
  warning: 13,
} as const;
/** Each look of a line has a grey twin (detail) and a bold one (total), this many places on. */
const DETAIL = 14;
const TOTAL = 28;

const NUMBER_FORMATS = ['#,##0', '#,##0.00', '#,##0.000', 'yyyy-mm-dd hh:mm', 'yyyy-mm-dd'];

/** Column letters of a 0-based column: 0 → A, 26 → AA. */
function letters(column: number): string {
  let name = '';
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

/** Days since 1899-12-30, the spreadsheet's calendar, of an ISO day or instant (UTC). */
function serial(iso: string): number {
  return (Date.parse(iso) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

function textCell(at: string, text: string, look: number): string {
  // Always a string: a text beginning with "=" is never a formula.
  // A spreadsheet reads "_x0041_" as the character it names: the first "_" is written as one itself.
  const literal = text.replace(/_(?=x[0-9a-fA-F]{4}_)/g, '_x005F_');
  return `<c r="${at}" s="${look}" t="inlineStr"><is><t xml:space="preserve">${xmlText(literal)}</t></is></c>`;
}

function valueCell(at: string, value: string | null, kind: ValueKind, shift: number): string {
  if (value === null || value === '') return `<c r="${at}" s="${LOOK.text + shift}"/>`;
  if (kind === 'money' || kind === 'count') {
    const digits = value.replace(/\D/g, '').replace(/^0+/, '').length;
    // A spreadsheet keeps 15 digits: a longer number stays exact as text.
    if (digits > 15) return textCell(at, displayValue(value, kind), LOOK.text + shift);
    const places = value.split('.')[1]?.length ?? 0;
    const look =
      kind === 'count'
        ? LOOK.count
        : places === 0
          ? LOOK.money0
          : places === 3
            ? LOOK.money3
            : LOOK.money2;
    return `<c r="${at}" s="${look + shift}"><v>${value}</v></c>`;
  }
  const day = kind === 'instant' || kind === 'day' ? serial(value) : NaN;
  // A total writes its name in the first column, which may be one of dates.
  if (Number.isNaN(day)) return textCell(at, value, LOOK.text + shift);
  return `<c r="${at}" s="${LOOK[kind as 'instant' | 'day'] + shift}"><v>${day}</v></c>`;
}

/** Writes the report as one worksheet: numbers are numbers, dates are dates, text is text. */
export async function renderXlsx({ content, design, createdAt }: RenderInput): Promise<Buffer> {
  const rtl = content.language === 'ar';
  const columns = Math.max(2, ...content.tables.map((t) => t.columns.length));
  const last = letters(columns - 1);
  const rows: string[] = [];
  const merged: string[] = [];
  let r = 0;
  const line = (cells: string, height?: number) =>
    rows.push(`<row r="${r}"${height ? ` ht="${height}" customHeight="1"` : ''}>${cells}</row>`);
  const wide = (text: string, look: number, height?: number) => {
    r += 1;
    line(textCell(`A${r}`, text, look), height);
    merged.push(`A${r}:${last}${r}`);
  };

  const logo = design.logo && fitInside(design.logo, { width: 200, height: 68 });
  if (logo) {
    r += 1;
    line('', Math.ceil(logo.height * 0.75) + 8);
  }
  if (design.companyName) wide(design.companyName, LOOK.company);
  for (const text of design.companyLines) wide(text, LOOK.muted);
  if (design.headerText) wide(design.headerText, LOOK.muted);
  if (r > 0) r += 1;
  wide(content.title, LOOK.title, 26);
  if (content.note) wide(content.note, LOOK.muted);
  for (const fact of content.facts) {
    r += 1;
    if (columns > 2) merged.push(`B${r}:${last}${r}`);
    line(textCell(`A${r}`, fact.label, LOOK.muted) + valueCell(`B${r}`, fact.value, fact.kind, 0));
  }
  for (const text of content.warnings) {
    const perLine = Math.max(60, columns * 16);
    wide(text, LOOK.warning, Math.ceil(text.length / perLine) * 15 + 4);
  }

  let titlesAt = 0;
  let written = 0;
  for (const table of content.tables) {
    r += 1;
    if (table.title) wide(table.title, LOOK.company);
    r += 1;
    titlesAt = r;
    line(
      table.columns
        .map((c, i) => {
          const end = c.kind === 'money' || c.kind === 'count';
          return textCell(`${letters(i)}${r}`, c.label, end ? LOOK.headEnd : LOOK.head);
        })
        .join(''),
    );
    if (table.rows.length === 0) wide(table.empty, LOOK.muted);
    for (const row of table.rows) {
      written += 1;
      if (written % SLICE === 0) await breathe();
      r += 1;
      const shift = row.role === 'total' ? TOTAL : row.role === 'detail' ? DETAIL : 0;
      line(
        table.columns
          .map((c, i) => valueCell(`${letters(i)}${r}`, row.cells[i] ?? null, c.kind, shift))
          .join(''),
      );
    }
  }
  r += 1;
  // One under the other: the columns above are too narrow for a signature beside another.
  for (const name of design.signatures) {
    r += 1;
    wide(`${name}: ______________________`, LOOK.muted);
  }
  if (design.signatures.length > 0) r += 1;
  for (const text of [design.footerText, design.printedLine]) if (text) wide(text, LOOK.muted);

  const single = content.tables.length === 1;
  const widths = columnWidths(content.tables, content.facts, columns);
  const [, height] = PAPER[design.paper];
  const sheet =
    `${XML_HEAD}<worksheet xmlns="${SHEET}" xmlns:r="${OFFICE}">` +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<sheetViews><sheetView workbookViewId="0" showGridLines="0"${rtl ? ' rightToLeft="1"' : ''}>` +
    (single
      ? `<pane ySplit="${titlesAt}" topLeftCell="A${titlesAt + 1}" activePane="bottomLeft" state="frozen"/>`
      : '') +
    '</sheetView></sheetViews>' +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    `<mergeCells count="${merged.length}">${merged.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` +
    '<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.6" header="0.3" footer="0.3"/>' +
    `<pageSetup paperSize="${height === PAPER.A4[1] ? 9 : 1}" orientation="${design.orientation.toLowerCase()}" fitToWidth="1" fitToHeight="0"/>` +
    (design.pageNumbers
      ? '<headerFooter><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter>'
      : '') +
    `${logo ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;

  const image = design.logo;
  const name = sheetName(content.title);
  const titles = single
    ? `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${xmlText(name.replaceAll("'", "''"))}'!$${titlesAt}:$${titlesAt}</definedName></definedNames>`
    : '';
  const parts = [
    {
      name: '[Content_Types].xml',
      data: contentTypes(
        [
          ['/xl/workbook.xml', `${PART}.sheet.main+xml`],
          ['/xl/worksheets/sheet1.xml', `${PART}.worksheet+xml`],
          ['/xl/styles.xml', `${PART}.styles+xml`],
          ['/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'],
          ...(image
            ? [
                [
                  '/xl/drawings/drawing1.xml',
                  'application/vnd.openxmlformats-officedocument.drawing+xml',
                ] as [string, string],
              ]
            : []),
        ],
        image,
      ),
    },
    {
      name: '_rels/.rels',
      data: relationships([
        { id: 'rId1', type: `${OFFICE}/officeDocument`, target: 'xl/workbook.xml' },
        {
          id: 'rId2',
          type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
          target: 'docProps/core.xml',
        },
      ]),
    },
    { name: 'docProps/core.xml', data: coreProperties(content.title, content.language, createdAt) },
    {
      name: 'xl/workbook.xml',
      data:
        `${XML_HEAD}<workbook xmlns="${SHEET}" xmlns:r="${OFFICE}"><sheets>` +
        `<sheet name="${xmlText(name)}" sheetId="1" r:id="rId1"/></sheets>${titles}</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: relationships([
        { id: 'rId1', type: `${OFFICE}/worksheet`, target: 'worksheets/sheet1.xml' },
        { id: 'rId2', type: `${OFFICE}/styles`, target: 'styles.xml' },
      ]),
    },
    { name: 'xl/styles.xml', data: styles(design.accentColor, rtl) },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ];
  if (!image || !logo) return zip(parts, createdAt);
  const picture = `logo.${imageExtension(image.type)}`;
  const column =
    design.logoPosition === 'START'
      ? 0
      : design.logoPosition === 'END'
        ? columns - 1
        : Math.floor(columns / 2);
  return zip(
    [
      ...parts,
      {
        name: 'xl/worksheets/_rels/sheet1.xml.rels',
        data: relationships([
          { id: 'rId1', type: `${OFFICE}/drawing`, target: '../drawings/drawing1.xml' },
        ]),
      },
      {
        name: 'xl/drawings/_rels/drawing1.xml.rels',
        data: relationships([
          { id: 'rId1', type: `${OFFICE}/image`, target: `../media/${picture}` },
        ]),
      },
      { name: 'xl/drawings/drawing1.xml', data: logoDrawing(column, logo) },
      { name: `xl/media/${picture}`, data: image.bytes },
    ],
    createdAt,
  );
}

/** 31 characters, none a sheet name may not hold, no apostrophe at either end, never "History". */
function sheetName(title: string): string {
  const name = title
    .replace(/[\\/?*[\]:\p{Cc}]/gu, ' ')
    .slice(0, 31)
    .replace(/^[\s']+|[\s']+$/g, '');
  return name === '' || name.toLowerCase() === 'history' ? 'Report' : name;
}

/** Characters each column needs, within reason: long texts wrap. */
function columnWidths(
  tables: DocumentTable[],
  facts: RenderInput['content']['facts'],
  columns: number,
): number[] {
  return Array.from({ length: columns }, (_, i) => {
    let most = i === 0 ? Math.max(0, ...facts.map((f) => f.label.length)) : 0;
    if (i === 1) most = Math.max(most, ...facts.map((f) => displayValue(f.value, f.kind).length));
    for (const table of tables) {
      const column = table.columns[i];
      if (!column) continue;
      const lengthOf = (row: DocumentRow) =>
        displayValue(row.cells[i] ?? null, column.kind).length + (row.role === 'total' ? 2 : 0);
      // Every line, the total at the end included: a number too wide for its column shows as ####.
      most = table.rows.reduce(
        (widest, row) => Math.max(widest, lengthOf(row)),
        Math.max(most, column.label.length),
      );
    }
    return Math.min(46, Math.max(11, most + 3));
  });
}

function logoDrawing(column: number, size: { width: number; height: number }): string {
  const ext = `cx="${Math.round(size.width * EMU)}" cy="${Math.round(size.height * EMU)}"`;
  const ns = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
  return (
    `${XML_HEAD}<xdr:wsDr xmlns:xdr="${ns}" xmlns:a="${DRAWING}"><xdr:oneCellAnchor>` +
    `<xdr:from><xdr:col>${column}</xdr:col><xdr:colOff>38100</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>38100</xdr:rowOff></xdr:from>` +
    `<xdr:ext ${ext}/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip xmlns:r="${OFFICE}" r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
    `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${ext}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>` +
    '<xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>'
  );
}

function styles(accent: string, rtl: boolean): string {
  // Said for every cell: programs disagree on what an unsaid side means in a right-to-left sheet.
  const start = ` horizontal="${rtl ? 'right' : 'left'}"`;
  const end = ` horizontal="${rtl ? 'left' : 'right'}" indent="1"`;
  const hex = `FF${accent.slice(1).toUpperCase()}`;
  const font = (size: number, extra = '', color = 'FF1F1B18') =>
    `<font>${extra}<sz val="${size}"/><color rgb="${color}"/><name val="Arial"/><family val="2"/></font>`;
  const fill = (color: string) =>
    `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`;
  const xf = (number: number, f: number, bg: number, border: number, align = '') =>
    `<xf numFmtId="${number}" fontId="${f}" fillId="${bg}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"${align}/></xf>`;
  const wrap = ` wrapText="1"${start}`;
  // The looks of LOOK in order; `f` and `bg` change for a detail or a total line.
  const looks = (f: number, bg: number) => [
    xf(0, 0, 0, 0, start),
    xf(0, 1, 0, 0, start),
    xf(0, 2, 0, 0, start),
    xf(0, 3, 0, 0, wrap),
    xf(0, 4, 2, 2, wrap),
    xf(0, 4, 2, 2, ` wrapText="1"${end}`),
    xf(49, f, bg, 1, wrap),
    xf(164, f, bg, 1, end),
    xf(165, f, bg, 1, end),
    xf(166, f, bg, 1, end),
    xf(164, f, bg, 1, end),
    xf(167, f, bg, 1, start),
    xf(168, f, bg, 1, start),
    xf(0, 0, 3, 0, wrap),
  ];
  const all = [...looks(0, 0), ...looks(3, 0), ...looks(4, 4)];
  const thin = '<bottom style="hair"><color rgb="FFD6D0CA"/></bottom>';
  return (
    `${XML_HEAD}<styleSheet xmlns="${SHEET}">` +
    `<numFmts count="${NUMBER_FORMATS.length}">${NUMBER_FORMATS.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xmlText(f)}"/>`).join('')}</numFmts>` +
    `<fonts count="5">${font(10)}${font(16, '<b/>')}${font(12, '<b/>')}${font(10, '', 'FF68605A')}${font(10, '<b/>')}</fonts>` +
    `<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FFF1ECE7')}${fill('FFFFF4E0')}${fill('FFF3F0ED')}</fills>` +
    `<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/>${thin}<diagonal/></border>` +
    `<border><left/><right/><top/><bottom style="medium"><color rgb="${hex}"/></bottom><diagonal/></border></borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${all.length}">${all.join('')}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  );
}
