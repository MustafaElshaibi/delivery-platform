import {
  breathe,
  displayValue,
  type DocumentTable,
  isNumeric,
  PAPER,
  type RenderInput,
  SLICE,
  type ValueKind,
} from './document.js';
import { directionOf, keepOrder } from './arabic.js';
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

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PART = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const EMU = 9525;
/** Half points, as Word counts text. */
const TEXT_SIZE = { SMALL: 15, NORMAL: 17, LARGE: 20 } as const;
const MUTED = '68605A';

interface RunLook {
  bold?: boolean;
  size?: number;
  color?: string;
}
type Align = 'start' | 'center' | 'end';

/** Writes the report as a Word document whose texts and tables can be edited. */
export async function renderDocx({ content, design, createdAt }: RenderInput): Promise<Buffer> {
  const rtl = content.language === 'ar';
  const size = TEXT_SIZE[design.textSize];
  const accent = design.accentColor.slice(1).toUpperCase();
  const [short, long] = PAPER[design.paper];
  const landscape = design.orientation === 'LANDSCAPE';
  // Twentieths of a point.
  const page = [short, long].map((v) => Math.round(v * 20)) as [number, number];
  if (landscape) page.reverse();
  const margin = 720;
  const inner = page[0] - margin * 2;

  /** A run in its own direction: a Latin name or a figure keeps its order inside Arabic text. */
  const run = (text: string, look: RunLook = {}, kind: ValueKind = 'text') => {
    const right = kind === 'text' ? directionOf(text, rtl ? 'rtl' : 'ltr') === 'rtl' : false;
    const shown = rtl && kind !== 'text' ? keepOrder(text) : text;
    const parts = shown.split(/\r?\n/).map((t) => `<w:t xml:space="preserve">${xmlText(t)}</w:t>`);
    const s = look.size ?? size;
    return (
      `<w:r><w:rPr>${look.bold ? '<w:b/><w:bCs/>' : ''}${look.color ? `<w:color w:val="${look.color}"/>` : ''}` +
      `<w:sz w:val="${s}"/><w:szCs w:val="${s}"/>${right ? '<w:rtl/>' : ''}</w:rPr>${parts.join('<w:br/>')}</w:r>`
    );
  };
  // In a right-to-left paragraph Word's "left" is the start side, so "right" is the end.
  const side = { start: 'left', center: 'center', end: 'right' } as const;
  const paragraph = (runs: string, align: Align = 'start', extra = '', after = 40, before = 0) =>
    `<w:p><w:pPr>${extra}${rtl ? '<w:bidi/>' : ''}<w:spacing w:before="${before}" w:after="${after}"/><w:jc w:val="${side[align]}"/></w:pPr>${runs}</w:p>`;
  const cell = (width: number, inside: string, shade?: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : ''}</w:tcPr>${inside}</w:tc>`;
  const border = (name: string, color: string, width: number) =>
    `<w:${name} w:val="single" w:sz="${width}" w:space="0" w:color="${color}"/>`;
  const table = (widths: number[], rows: string, borders: string) =>
    `<w:tbl><w:tblPr>${rtl ? '<w:bidiVisual/>' : ''}<w:tblW w:w="${inner}" w:type="dxa"/>` +
    `<w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="30" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`;

  const body: string[] = [];
  const { logo } = design;
  const picture = logo ? logoRun(fitInside(logo, { width: 200, height: 68 })) : '';
  const company = [
    design.companyName && run(design.companyName, { bold: true, size: Math.round(size * 1.5) }),
    ...design.companyLines.map((t) => run(t, { color: MUTED })),
    design.headerText && run(design.headerText),
  ].filter((r): r is string => Boolean(r));
  const centred = design.logoPosition === 'CENTER';
  if (logo && !centred && company.length > 0) {
    const wide = Math.round(inner * 0.68);
    const texts = cell(wide, company.map((r) => paragraph(r, 'start', '', 10)).join(''));
    const image = cell(
      inner - wide,
      paragraph(picture, design.logoPosition === 'END' ? 'end' : 'start'),
    );
    const start = design.logoPosition === 'START';
    body.push(
      table(
        start ? [inner - wide, wide] : [wide, inner - wide],
        `<w:tr>${start ? image + texts : texts + image}</w:tr>`,
        '',
      ),
    );
  } else {
    const align = centred ? 'center' : 'start';
    if (logo)
      body.push(
        paragraph(picture, centred ? 'center' : design.logoPosition === 'END' ? 'end' : 'start'),
      );
    for (const r of company) body.push(paragraph(r, align, '', 10));
  }
  const underline = `<w:pBdr>${border('bottom', accent, 12)}</w:pBdr>`;
  body.push(
    paragraph(
      run(content.title, { bold: true, size: Math.round(size * 1.9) }),
      'start',
      underline,
      140,
    ),
  );
  if (content.note) body.push(paragraph(run(content.note, { color: MUTED }), 'start', '', 80));
  for (const fact of content.facts) {
    body.push(
      paragraph(
        run(`${fact.label}: `, { color: MUTED }) +
          run(displayValue(fact.value, fact.kind), {}, fact.kind),
        'start',
        '',
        20,
      ),
    );
  }
  const shaded = '<w:shd w:val="clear" w:color="auto" w:fill="FFF4E0"/>';
  for (const text of content.warnings) body.push(paragraph(run(text), 'start', shaded, 100));

  let written = 0;
  for (const t of content.tables) {
    const heading = t.title ? run(t.title, { bold: true, size: Math.round(size * 1.2) }) : '';
    body.push(paragraph(heading, 'start', heading ? '<w:keepNext/>' : '', 60, heading ? 240 : 0));
    const { widths, textSize } = fit(t, inner, size);
    const head = t.columns.map((c, i) =>
      cell(
        widths[i]!,
        paragraph(
          run(c.label, { bold: true, size: textSize }),
          isNumeric(c.kind) ? 'end' : 'start',
          '',
          0,
        ),
        'F1ECE7',
      ),
    );
    const rows = [`<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${head.join('')}</w:tr>`];
    for (const row of t.rows) {
      written += 1;
      if (written % SLICE === 0) await breathe();
      const look: RunLook = {
        size: textSize,
        bold: row.role === 'total',
        ...(row.role === 'detail' ? { color: MUTED } : {}),
      };
      const cells = t.columns.map((c, i) => {
        const text = displayValue(row.cells[i] ?? null, c.kind);
        const indent = row.role === 'detail' && i === 0 ? '<w:ind w:left="200"/>' : '';
        const inside = `<w:p><w:pPr>${rtl ? '<w:bidi/>' : ''}<w:spacing w:before="0" w:after="0"/>${indent}<w:jc w:val="${side[isNumeric(c.kind) ? 'end' : 'start']}"/></w:pPr>${text ? run(text, look, c.kind) : ''}</w:p>`;
        return cell(widths[i]!, inside, row.role === 'total' ? 'F3F0ED' : undefined);
      });
      rows.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.join('')}</w:tr>`);
    }
    const grey = 'D6D0CA';
    body.push(
      table(
        widths,
        rows.join(''),
        border('top', accent, 8) + border('bottom', grey, 4) + border('insideH', grey, 4),
      ),
    );
    if (t.rows.length === 0) body.push(paragraph(run(t.empty, { color: MUTED })));
  }
  if (design.signatures.length > 0) {
    body.push(paragraph('', 'start', '', 500));
    const width = Math.floor(inner / design.signatures.length);
    const cells = design.signatures.map((name) =>
      cell(width, paragraph(run('____________________')) + paragraph(run(name, { color: MUTED }))),
    );
    body.push(
      table(
        design.signatures.map(() => width),
        `<w:tr>${cells.join('')}</w:tr>`,
        '',
      ),
    );
  }
  body.push(paragraph('', 'start', '', 0));

  const field = (code: string) =>
    `<w:r><w:rPr><w:sz w:val="15"/><w:szCs w:val="15"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const small = { size: 15, color: MUTED };
  const foot = [
    design.footerText && paragraph(run(design.footerText, small), 'start', '', 0),
    design.printedLine && paragraph(run(design.printedLine, small), 'start', '', 0),
    design.pageNumbers &&
      paragraph(`${field('PAGE')}${run(' / ', small)}${field('NUMPAGES')}`, 'center', '', 0),
  ].filter(Boolean);
  const footer = `${XML_HEAD}<w:ftr xmlns:w="${WORD}">${foot.join('') || paragraph('')}</w:ftr>`;

  const document =
    `${XML_HEAD}<w:document xmlns:w="${WORD}" xmlns:r="${OFFICE}" ` +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
    `<w:body>${body.join('')}<w:sectPr><w:footerReference w:type="default" r:id="rId2"/>` +
    `<w:pgSz w:w="${page[0]}" w:h="${page[1]}"${landscape ? ' w:orient="landscape"' : ''}/>` +
    `<w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="360" w:footer="360" w:gutter="0"/>` +
    `${rtl ? '<w:bidi/>' : ''}</w:sectPr></w:body></w:document>`;
  const file = logo ? `media/logo.${imageExtension(logo.type)}` : null;
  return zip(
    [
      {
        name: '[Content_Types].xml',
        data: contentTypes(
          [
            ['/word/document.xml', `${PART}.document.main+xml`],
            ['/word/styles.xml', `${PART}.styles+xml`],
            ['/word/footer1.xml', `${PART}.footer+xml`],
            ['/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'],
          ],
          logo,
        ),
      },
      {
        name: '_rels/.rels',
        data: relationships([
          { id: 'rId1', type: `${OFFICE}/officeDocument`, target: 'word/document.xml' },
          {
            id: 'rId2',
            type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
            target: 'docProps/core.xml',
          },
        ]),
      },
      {
        name: 'docProps/core.xml',
        data: coreProperties(content.title, content.language, createdAt),
      },
      {
        name: 'word/_rels/document.xml.rels',
        data: relationships([
          { id: 'rId1', type: `${OFFICE}/styles`, target: 'styles.xml' },
          { id: 'rId2', type: `${OFFICE}/footer`, target: 'footer1.xml' },
          ...(file ? [{ id: 'rId3', type: `${OFFICE}/image`, target: file }] : []),
        ]),
      },
      { name: 'word/styles.xml', data: styles(size, content.language) },
      { name: 'word/footer1.xml', data: footer },
      { name: 'word/document.xml', data: document },
      ...(file && logo ? [{ name: `word/${file}`, data: logo.bytes }] : []),
    ],
    createdAt,
  );
}

/** A cell's side margins, and a little to spare. In twentieths of a point, as every width here. */
const CELL_PADDING = 200;
/** How far a detail line starts in from its column's edge. */
const INDENT = 200;

/** Arial's widths, in shares of the text size: digits and separators exactly, letters at most. */
function emWidth(text: string): number {
  let em = 0;
  for (const c of text) {
    em += c >= '0' && c <= '9' ? 0.556 : ',.: '.includes(c) ? 0.278 : c === '-' ? 0.333 : 0.65;
  }
  return em;
}

/**
 * Column widths that add up to the page, and the text size they hold at. No figure, date or column
 * title is cut in two: the text columns give up room first, then the text of the table gets smaller.
 */
function fit(
  table: DocumentTable,
  inner: number,
  size: number,
): { widths: number[]; textSize: number } {
  const columns = table.columns.map((c, i) => {
    // Figures never break; a date and its time may part, at the space between them.
    const whole = isNumeric(c.kind) || c.kind === 'instant' || c.kind === 'day';
    const title = Math.max(...c.label.split(' ').map(emWidth));
    let widest = 0;
    let indent = 0;
    for (const row of table.rows) {
      const text = displayValue(row.cells[i] ?? null, c.kind);
      if (i === 0 && row.role === 'detail') indent = INDENT;
      widest = Math.max(widest, emWidth(text));
    }
    const solid = Math.max(title, ...(whole ? [widest] : [Math.min(widest, 5)]));
    return { solid, wanted: Math.max(solid, whole ? widest : Math.min(widest, 18)), indent };
  });
  const fixed = columns.reduce((sum, c) => sum + CELL_PADDING + c.indent, 0);
  const solid = columns.reduce((sum, c) => sum + c.solid, 0);
  // One half point of text is ten twentieths of a point wide per unit of width.
  const textSize = Math.max(6, Math.min(size, Math.floor((inner - fixed) / (solid * 10))));
  const least = columns.map((c) => c.solid * textSize * 10 + CELL_PADDING + c.indent);
  const more = columns.map((c) => (c.wanted - c.solid) * textSize * 10);
  const total = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const spare = Math.max(0, inner - total(least));
  const taken = total(more) > 0 ? Math.min(1, spare / total(more)) : 0;
  const asked = least.map((w, i) => w + more[i]! * taken);
  // What is still free goes to every column alike, so the table spans the page.
  const scale = inner / total(asked);
  const widths = asked.map((w) => Math.floor(w * scale));
  widths[widths.length - 1]! += inner - total(widths);
  return { widths, textSize };
}

function styles(size: number, language: string): string {
  const fonts = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/>';
  return (
    `${XML_HEAD}<w:styles xmlns:w="${WORD}"><w:docDefaults><w:rPrDefault><w:rPr>${fonts}` +
    `<w:color w:val="1F1B18"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` +
    `<w:lang w:val="${language === 'ar' ? 'ar-YE' : 'en-US'}" w:bidi="ar-YE"/></w:rPr></w:rPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>'
  );
}

function logoRun(size: { width: number; height: number }): string {
  const ext = `cx="${Math.round(size.width * EMU)}" cy="${Math.round(size.height * EMU)}"`;
  const pic = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${ext}/>` +
    `<wp:docPr id="1" name="Logo"/><a:graphic xmlns:a="${DRAWING}"><a:graphicData uri="${pic}">` +
    `<pic:pic xmlns:pic="${pic}"><pic:nvPicPr><pic:cNvPr id="1" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${ext}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  );
}
