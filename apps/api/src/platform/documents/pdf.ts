import { directionOf } from './arabic.js';
import {
  breathe,
  displayValue,
  type DocumentColumn,
  type DocumentRow,
  type DocumentTable,
  isNumeric,
  PAPER,
  type RenderInput,
  SLICE,
  type ValueKind,
} from './document.js';
import { reportFonts } from './font.js';
import { fitInside } from './image.js';
import { type Colour, PdfFile, type PdfPage, type TextStyle } from './pdf-file.js';

const INK: Colour = [31, 27, 24];
const MUTED: Colour = [104, 96, 90];
const LINE: Colour = [214, 208, 202];
const TOTAL: Colour = [243, 240, 237];
const WARNING: Colour = [255, 244, 224];
const TEXT_SIZE = { SMALL: 7.5, NORMAL: 8.5, LARGE: 10 } as const;
/** A wide table gets smaller text before any of its figures is cut in two. */
const SMALLEST = 3;
/** A column is exactly as wide as its longest text, give or take the last bit of a sum. */
const ROUNDING = 0.01;
const MARGIN = 36;
const FOOTER = 34;
const LEADING = 1.45;
/** A line that explains the one above it starts further in. */
const INDENT = 10;

const rgb = (hex: string): Colour =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as never;
/** A colour mixed into white. */
const tint = (c: Colour, share: number): Colour =>
  c.map((v) => Math.round(255 - (255 - v) * share)) as never;

type Side = 'start' | 'center' | 'end';

/** Writes the report on pages: heading on the first, column titles repeated, numbered. */
export async function renderPdf({ content, design, createdAt }: RenderInput): Promise<Buffer> {
  const upright = PAPER[design.paper];
  const landscape = design.orientation === 'LANDSCAPE';
  const pdf = new PdfFile(upright[landscape ? 1 : 0], upright[landscape ? 0 : 1], reportFonts());
  const writer = new Writer(pdf, content.language === 'ar', TEXT_SIZE[design.textSize]);
  writer.accent = rgb(design.accentColor);
  writer.heading({ content, design, createdAt });
  for (const table of content.tables) await writer.table(table);
  writer.signatures(design.signatures);
  writer.footers({ content, design, createdAt });
  return pdf.finish({
    title: content.title,
    language: content.language,
    createdAt,
    rtl: content.language === 'ar',
  });
}

class Writer {
  accent: Colour = INK;
  private page: PdfPage;
  private y = MARGIN;
  private readonly inner: number;
  /** Drawn at the top of every page after the first. */
  private running = '';

  constructor(
    private readonly pdf: PdfFile,
    private readonly rtl: boolean,
    private readonly size: number,
  ) {
    this.page = pdf.addPage();
    this.inner = pdf.width - MARGIN * 2;
  }

  private get bottom() {
    return this.pdf.height - MARGIN - FOOTER;
  }

  /** The left edge of a box that starts `x` from the start side of the page. */
  private left(x: number, width: number): number {
    return this.rtl ? this.pdf.width - MARGIN - x - width : MARGIN + x;
  }

  private directionFor(text: string, kind: ValueKind): 'rtl' | 'ltr' {
    return kind === 'text' ? directionOf(text, this.rtl ? 'rtl' : 'ltr') : 'ltr';
  }

  private newPage() {
    this.page = this.pdf.addPage();
    this.y = MARGIN;
    const style = {
      size: this.size,
      colour: MUTED,
      direction: this.directionFor(this.running, 'text'),
    };
    this.put(this.running, 0, this.inner, 'start', style);
    this.y += this.size * LEADING;
    this.pdf.rule(this.page, MARGIN, this.y, this.inner, LINE);
    this.y += this.size;
  }

  /** One line inside a box, at the current height. Moves nothing. */
  private put(text: string, x: number, width: number, side: Side, style: TextStyle, y = this.y) {
    const own = this.pdf.measure(text, style);
    const room = width - own;
    const toEnd = side === 'center' ? room / 2 : (side === 'end') !== this.rtl ? room : 0;
    const baseline = y + style.size * 0.95;
    this.pdf.text(this.page, text, this.left(x, width) + toEnd, baseline, style);
  }

  /** The lines a text takes in a width; a word longer than the line is cut where it must be. */
  private wrap(text: string, width: number, style: Omit<TextStyle, 'colour'>): string[] {
    const lines: string[] = [];
    width += ROUNDING;
    for (const paragraph of text.split(/\r?\n/)) {
      if (this.pdf.measure(paragraph, style) <= width) {
        lines.push(paragraph);
        continue;
      }
      let line = '';
      for (let word of paragraph.split(' ')) {
        const longer = line ? `${line} ${word}` : word;
        if (this.pdf.measure(longer, style) <= width) {
          line = longer;
          continue;
        }
        if (line) lines.push(line);
        while (this.pdf.measure(word, style) > width) {
          const letters = Array.from(word);
          let count = letters.length;
          while (count > 1 && this.pdf.measure(letters.slice(0, count).join(''), style) > width) {
            count--;
          }
          if (count === letters.length) break;
          lines.push(letters.slice(0, count).join(''));
          word = letters.slice(count).join('');
        }
        line = word;
      }
      lines.push(line);
    }
    return lines;
  }

  /** A paragraph across the page. */
  private paragraph(
    text: string,
    style: Omit<TextStyle, 'direction'>,
    x = 0,
    width = this.inner,
    side: Side = 'start',
  ) {
    const whole: TextStyle = { ...style, direction: this.directionFor(text, 'text') };
    for (const line of this.wrap(text, width, whole)) {
      this.put(line, x, width, side, whole);
      this.y += style.size * LEADING;
    }
  }

  heading({ content, design }: RenderInput) {
    const { size } = this;
    this.running = [design.companyName, content.title].filter(Boolean).join(' · ');
    this.pdf.box(this.page, 0, 0, this.pdf.width, 5, this.accent);
    const top = this.y;
    const box = { width: 150, height: 52 };
    const logo = design.logo && { image: design.logo, ...fitInside(design.logo, box) };
    const centred = design.logoPosition === 'CENTER';
    let textX = 0;
    if (logo) {
      const x = centred
        ? (this.inner - logo.width) / 2
        : design.logoPosition === 'END'
          ? this.inner - logo.width
          : 0;
      const at = this.left(x, logo.width);
      this.pdf.picture(this.page, logo.image, at, top, logo.width, logo.height);
      if (centred) this.y += logo.height + size;
      else if (design.logoPosition === 'START') textX = logo.width + 14;
    }
    const textWidth = this.inner - (logo && !centred ? logo.width + 14 : 0);
    const side: Side = centred ? 'center' : 'start';
    if (design.companyName) {
      this.paragraph(
        design.companyName,
        { bold: true, size: size * 1.5, colour: INK },
        textX,
        textWidth,
        side,
      );
    }
    for (const line of design.companyLines) {
      this.paragraph(line, { size, colour: MUTED }, textX, textWidth, side);
    }
    if (design.headerText) {
      this.y += 2;
      this.paragraph(design.headerText, { size, colour: INK }, textX, textWidth, side);
    }
    if (logo && !centred) this.y = Math.max(this.y, top + logo.height);
    if (this.y > top) {
      this.y += size * 0.9;
      this.pdf.rule(this.page, MARGIN, this.y, this.inner, LINE, 0.75);
      this.y += size * 1.2;
    }
    this.paragraph(content.title, { bold: true, size: size * 1.9, colour: INK });
    if (content.note) this.paragraph(content.note, { size, colour: MUTED });
    this.y += size * 0.5;
    this.facts(content.facts);
    for (const warning of content.warnings) this.warning(warning);
    this.y += size * 0.6;
  }

  /** Label and value pairs in two columns. */
  private facts(facts: RenderInput['content']['facts']) {
    const { size } = this;
    const gap = 16;
    const width = (this.inner - gap) / 2;
    for (let i = 0; i < facts.length; i += 2) {
      let height = 0;
      const top = this.y;
      facts.slice(i, i + 2).forEach((fact, column) => {
        const x = column * (width + gap);
        const label = `${fact.label}:`;
        const labelStyle: TextStyle = {
          size,
          colour: MUTED,
          direction: this.directionFor(label, 'text'),
        };
        const labelWidth = this.pdf.measure(label, labelStyle) + 5;
        this.put(label, x, labelWidth, 'start', labelStyle);
        const text = displayValue(fact.value, fact.kind);
        const style: TextStyle = {
          size,
          colour: INK,
          direction: this.directionFor(text, fact.kind),
        };
        const lines = this.wrap(text, width - labelWidth, style);
        lines.forEach((line, l) =>
          this.put(
            line,
            x + labelWidth,
            width - labelWidth,
            'start',
            style,
            top + l * size * LEADING,
          ),
        );
        height = Math.max(height, lines.length * size * LEADING);
      });
      this.y = top + height + size * 0.15;
    }
  }

  private warning(text: string) {
    const { size } = this;
    const direction = this.directionFor(text, 'text');
    const lines = this.wrap(text, this.inner - 16, { size, direction });
    const height = lines.length * size * LEADING + size;
    this.y += size * 0.5;
    this.pdf.box(this.page, MARGIN, this.y, this.inner, height, WARNING);
    this.y += size * 0.55;
    this.paragraph(text, { size, colour: INK }, 8, this.inner - 16);
    this.y += size * 0.45;
  }

  /** Column widths that fit the page, and the text size they fit at. */
  private columns(table: DocumentTable): { size: number; widths: number[] } {
    const pad = 8;
    for (let size = this.size; ; size -= 0.5) {
      const wanted = table.columns.map((column, i) => {
        const direction = this.rtl ? 'rtl' : 'ltr';
        const numeric = column.kind !== 'text' && column.kind !== 'code';
        const label = Math.max(
          ...column.label
            .split(' ')
            .map((w) => this.pdf.measure(w, { size, bold: true, direction })),
        );
        const texts = table.rows.map((r) => ({
          text: displayValue(r.cells[i] ?? null, column.kind),
          bold: r.role === 'total',
        }));
        // Digits differ in width, so every figure is measured. Of the words, which may wrap, the
        // longest few decide.
        const measured = numeric
          ? texts
          : texts.sort((a, b) => b.text.length - a.text.length).slice(0, 12);
        const widest = measured.reduce(
          (most, c) =>
            Math.max(most, this.pdf.measure(c.text, { size, bold: c.bold, direction: 'ltr' })),
          0,
        );
        const indent = i === 0 && table.rows.some((r) => r.role === 'detail') ? INDENT : 0;
        const full = Math.max(label, widest) + pad + indent;
        return { full, least: numeric ? full : Math.min(full, Math.max(label + pad, 54)) };
      });
      const least = wanted.reduce((sum, w) => sum + w.least, 0);
      if (least > this.inner && size - 0.5 >= SMALLEST) continue;
      const spare = Math.max(0, this.inner - least);
      const flexible = wanted.reduce((sum, w) => sum + (w.full - w.least), 0);
      const share = flexible > 0 ? Math.min(1, spare / flexible) : 0;
      const widths = wanted.map((w) => w.least + (w.full - w.least) * share);
      const used = widths.reduce((sum, w) => sum + w, 0);
      // What is still free goes to every column alike, so the table spans the page.
      const scale = this.inner / used;
      return {
        size: size * Math.min(1, scale < 1 ? scale : 1),
        widths: widths.map((w) => w * scale),
      };
    }
  }

  async table(table: DocumentTable) {
    if (this.y + this.size * 8 > this.bottom) this.newPage();
    if (table.title) {
      this.y += this.size * 0.4;
      this.paragraph(table.title, { bold: true, size: this.size * 1.2, colour: INK });
      this.y += this.size * 0.3;
    }
    const { size, widths } = this.columns(table);
    this.columnTitles(table.columns, widths, size);
    if (table.rows.length === 0) {
      this.y += size * 0.5;
      this.paragraph(table.empty, { size, colour: MUTED }, 4, this.inner - 8);
    }
    for (const [i, row] of table.rows.entries()) {
      if (i > 0 && i % SLICE === 0) await breathe();
      this.row(table.columns, widths, size, row);
    }
    this.y += this.size * 1.4;
  }

  private columnTitles(columns: DocumentColumn[], widths: number[], size: number) {
    const direction = this.rtl ? 'rtl' : 'ltr';
    const style: TextStyle = { bold: true, size, colour: INK, direction };
    const cells = columns.map((c, i) => this.wrap(c.label, widths[i]! - 8, style));
    const height = Math.max(1, ...cells.map((c) => c.length)) * size * LEADING + size * 0.7;
    this.pdf.box(this.page, MARGIN, this.y, this.inner, height, tint(this.accent, 0.12));
    this.cells(
      columns,
      widths,
      cells.map((lines) => ({ lines, style })),
      this.y + size * 0.4,
    );
    this.y += height;
    this.pdf.rule(this.page, MARGIN, this.y, this.inner, this.accent, 0.75);
  }

  private row(columns: DocumentColumn[], widths: number[], size: number, row: DocumentRow) {
    const bold = row.role === 'total';
    const cells = columns.map((column, i) => {
      const text = displayValue(row.cells[i] ?? null, column.kind);
      const style: TextStyle = {
        bold,
        size,
        colour: row.role === 'detail' ? MUTED : INK,
        direction: this.directionFor(text, column.kind),
      };
      const indent = row.role === 'detail' && i === 0 ? INDENT : 0;
      return { lines: this.wrap(text, widths[i]! - 8 - indent, style), style, indent };
    });
    const height = Math.max(1, ...cells.map((c) => c.lines.length)) * size * LEADING + size * 0.6;
    if (this.y + height > this.bottom) {
      this.newPage();
      this.columnTitles(columns, widths, size);
    }
    if (bold) this.pdf.box(this.page, MARGIN, this.y, this.inner, height, TOTAL);
    this.cells(columns, widths, cells, this.y + size * 0.3);
    this.y += height;
    this.pdf.rule(this.page, MARGIN, this.y, this.inner, LINE, 0.4);
  }

  private cells(
    columns: DocumentColumn[],
    widths: number[],
    cells: { lines: string[]; style: TextStyle; indent?: number }[],
    top: number,
  ) {
    let x = 0;
    columns.forEach((column, i) => {
      const { lines, style, indent = 0 } = cells[i]!;
      const side = isNumeric(column.kind) ? 'end' : 'start';
      lines.forEach((line, l) =>
        this.put(
          line,
          x + 4 + indent,
          widths[i]! - 8 - indent,
          side,
          style,
          top + l * style.size * LEADING,
        ),
      );
      x += widths[i]!;
    });
  }

  signatures(names: string[]) {
    if (names.length === 0) return;
    if (this.y + 60 > this.bottom) this.newPage();
    this.y += 34;
    const gap = 24;
    const width = (this.inner - gap * (names.length - 1)) / names.length;
    names.forEach((name, i) => {
      const x = i * (width + gap);
      this.pdf.rule(this.page, this.left(x, width), this.y, width, MUTED, 0.6);
      const style: TextStyle = {
        size: this.size,
        colour: MUTED,
        direction: this.directionFor(name, 'text'),
      };
      this.put(name, x, width, 'start', style, this.y + 5);
    });
    this.y += 20;
  }

  /** Once every page exists: the footer names how many there are. */
  footers({ design, content }: RenderInput) {
    const size = Math.max(6.5, this.size * 0.85);
    const total = this.pdf.pages.length;
    this.pdf.pages.forEach((page, i) => {
      this.page = page;
      const y = this.pdf.height - MARGIN - FOOTER + 12;
      this.pdf.rule(page, MARGIN, y - 4, this.inner, LINE);
      const base = { size, colour: MUTED };
      const number = pageNumber(content.language, i + 1, total);
      const direction = this.rtl ? 'rtl' : 'ltr';
      if (design.pageNumbers) {
        this.put(number, this.inner - 110, 110, 'end', { ...base, direction }, y);
      }
      const width = this.inner - 120;
      const lines = [design.footerText, design.printedLine].filter((l): l is string => Boolean(l));
      lines
        .flatMap((text) => {
          const style = { ...base, direction: this.directionFor(text, 'text') };
          return this.wrap(text, width, style).map((line) => ({ line, style }));
        })
        .slice(0, 3)
        .forEach(({ line, style }, l) =>
          this.put(line, 0, width, 'start', style, y + l * size * 1.35),
        );
    });
  }
}

export const pageNumber = (language: 'ar' | 'en', page: number, total: number) =>
  language === 'ar' ? `صفحة ${page} من ${total}` : `Page ${page} of ${total}`;
