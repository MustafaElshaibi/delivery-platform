import { deflateSync } from 'node:zlib';
import { isMark, visualLine } from './arabic.js';
import type { DocumentImage } from './document.js';
import type { ReportFont } from './font.js';
import { decodePng, jpegFrame } from './image.js';

export type Colour = readonly [number, number, number];

const n = (value: number) => (Math.round(value * 100) / 100).toString();
const colour = (c: Colour) => c.map((v) => n(v / 255)).join(' ');

interface FontUse {
  font: ReportFont;
  name: string;
  /** Glyphs drawn, with the text each stands for (so the file can be searched and copied). */
  used: Map<number, string>;
}

interface Line {
  width: number;
  /** Glyphs that advance, then marks with their place on the line. */
  glyphs: number[];
  marks: { glyph: number; x: number }[];
}

export interface TextStyle {
  bold?: boolean;
  size: number;
  colour: Colour;
  direction: 'rtl' | 'ltr';
}

/** One page being drawn. Positions are points from the top left corner. */
export interface PdfPage {
  ops: string[];
}

/**
 * A PDF 1.7 file written by hand (no dependency): pages of text, lines, boxes and one picture,
 * with the fonts it used embedded. What a report needs and nothing more.
 */
export class PdfFile {
  readonly pages: PdfPage[] = [];
  private readonly fonts: Record<'regular' | 'bold', FontUse>;
  private readonly lines = new Map<string, Line>();
  private image: DocumentImage | null = null;

  constructor(
    readonly width: number,
    readonly height: number,
    fonts: { regular: ReportFont; bold: ReportFont },
  ) {
    this.fonts = {
      regular: { font: fonts.regular, name: 'F1', used: new Map() },
      bold: { font: fonts.bold, name: 'F2', used: new Map() },
    };
  }

  addPage(): PdfPage {
    const page: PdfPage = { ops: [] };
    this.pages.push(page);
    return page;
  }

  /** Width of one line in font units at size 1. */
  measure(text: string, style: Pick<TextStyle, 'bold' | 'size' | 'direction'>): number {
    return this.line(text, style.bold ?? false, style.direction).width * style.size;
  }

  private line(text: string, bold: boolean, direction: 'rtl' | 'ltr'): Line {
    const key = `${bold ? 'b' : 'r'}${direction}${text}`;
    const known = this.lines.get(key);
    if (known) return known;
    const use = this.fonts[bold ? 'bold' : 'regular'];
    const scale = 1 / use.font.unitsPerEm;
    const line: Line = { width: 0, glyphs: [], marks: [] };
    let before = 0;
    for (const char of visualLine(text, direction)) {
      const glyph = use.font.glyphOf(char.glyph);
      if (!use.used.has(glyph)) use.used.set(glyph, glyph === 0 ? '\uFFFD' : char.text);
      if (isMark(char.glyph)) {
        line.marks.push({ glyph, x: line.width - before / 2 - use.font.middle(glyph) * scale });
        continue;
      }
      before = use.font.advance(glyph) * scale;
      line.glyphs.push(glyph);
      line.width += before;
    }
    if (this.lines.size > 5000) this.lines.clear();
    this.lines.set(key, line);
    return line;
  }

  /** Draws one line with its left edge at `x` and its baseline at `y`. */
  text(page: PdfPage, text: string, x: number, y: number, style: TextStyle): void {
    if (!text) return;
    const line = this.line(text, style.bold ?? false, style.direction);
    const use = this.fonts[style.bold ? 'bold' : 'regular'];
    const hex = (glyph: number) => glyph.toString(16).padStart(4, '0');
    const show = (glyphs: number[], left: number) =>
      `BT /${use.name} ${n(style.size)} Tf ${n(left)} ${n(this.height - y)} Td <${glyphs.map(hex).join('')}> Tj ET`;
    page.ops.push(
      `${colour(style.colour)} rg`,
      show(line.glyphs, x),
      ...line.marks.map((m) => show([m.glyph], x + m.x * style.size)),
    );
  }

  box(page: PdfPage, x: number, y: number, width: number, height: number, fill: Colour): void {
    page.ops.push(
      `${colour(fill)} rg ${n(x)} ${n(this.height - y - height)} ${n(width)} ${n(height)} re f`,
    );
  }

  rule(page: PdfPage, x: number, y: number, width: number, stroke: Colour, weight = 0.5): void {
    const at = n(this.height - y);
    page.ops.push(`${colour(stroke)} RG ${n(weight)} w ${n(x)} ${at} m ${n(x + width)} ${at} l S`);
  }

  picture(page: PdfPage, image: DocumentImage, x: number, y: number, w: number, h: number): void {
    this.image = image;
    page.ops.push(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(this.height - y - h)} cm /Logo Do Q`);
  }

  finish(info: { title: string; language: string; createdAt: Date; rtl: boolean }): Buffer {
    const objects: Buffer[] = [];
    const add = (body: string | Buffer) => objects.push(Buffer.from(body));
    const stream = (dictionary: string, data: Buffer, packed = false) => {
      const bytes = packed ? data : deflateSync(data);
      return add(
        Buffer.concat([
          Buffer.from(
            `<<${dictionary}${packed ? '' : ' /Filter /FlateDecode'} /Length ${bytes.length}>>\nstream\n`,
          ),
          bytes,
          Buffer.from('\nendstream'),
        ]),
      );
    };
    // 1 catalogue, 2 page tree and 3 information are filled in at the end.
    objects.push(Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0));
    const fonts = Object.values(this.fonts)
      .filter((use) => use.used.size > 0)
      .map((use) => `/${use.name} ${this.embed(use, add, stream)} 0 R`);
    const logo = this.image ? `/XObject <</Logo ${embedImage(this.image, stream)} 0 R>>` : '';
    const kids = this.pages.map((page) => {
      const content = stream('', Buffer.from(page.ops.join('\n')));
      return add(
        `<</Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(this.width)} ${n(this.height)}] ` +
          `/Resources <</Font <<${fonts.join(' ')}>> ${logo}>> /Contents ${content} 0 R>>`,
      );
    });
    objects[0] = Buffer.from(
      `<</Type /Catalog /Pages 2 0 R /Lang (${info.language}) ` +
        `/ViewerPreferences <</DisplayDocTitle true /Direction /${info.rtl ? 'R2L' : 'L2R'}>>>>`,
    );
    objects[1] = Buffer.from(
      `<</Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}]>>`,
    );
    const stamp = info.createdAt.toISOString().replace(/\D/g, '').slice(0, 14);
    objects[2] = Buffer.from(`<</Title <feff${utf16(info.title)}> /CreationDate (D:${stamp}Z)>>`);

    const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    let offset = parts[0]!.length;
    const offsets = objects.map((body, i) => {
      const at = offset;
      const whole = Buffer.concat([
        Buffer.from(`${i + 1} 0 obj\n`),
        body,
        Buffer.from('\nendobj\n'),
      ]);
      parts.push(whole);
      offset += whole.length;
      return at;
    });
    const table = offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
    parts.push(
      Buffer.from(
        `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}` +
          `trailer\n<</Size ${objects.length + 1} /Root 1 0 R /Info 3 0 R>>\nstartxref\n${offset}\n%%EOF\n`,
      ),
    );
    return Buffer.concat(parts);
  }

  private embed(
    { font, used }: FontUse,
    add: (body: string) => number,
    stream: (dictionary: string, data: Buffer) => number,
  ): number {
    const data = font.subset(used.keys());
    const file = stream(`/Length1 ${data.length}`, data);
    const scale = 1000 / font.unitsPerEm;
    // A subset is named with six letters of its own (ISO 32000, 9.6.4).
    const name = `WASSEL+${font.name}`;
    const descriptor = add(
      `<</Type /FontDescriptor /FontName /${name} /Flags 4 /ItalicAngle 0 /StemV 80 ` +
        `/FontBBox [${font.box.map((v) => Math.round(v * scale)).join(' ')}] ` +
        `/Ascent ${font.ascent * scale} /Descent ${font.descent * scale} /CapHeight 700 /FontFile2 ${file} 0 R>>`,
    );
    const glyphs = [...used.keys()].sort((a, b) => a - b);
    const widths = glyphs.map((g) => `${g} [${n(font.advance(g) * scale)}]`).join(' ');
    const child = add(
      `<</Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDToGIDMap /Identity ` +
        `/CIDSystemInfo <</Registry (Adobe) /Ordering (Identity) /Supplement 0>> ` +
        `/FontDescriptor ${descriptor} 0 R /DW 1000 /W [${widths}]>>`,
    );
    const hex = (g: number) => g.toString(16).padStart(4, '0');
    const blocks: string[] = [];
    for (let i = 0; i < glyphs.length; i += 100) {
      const rows = glyphs.slice(i, i + 100).map((g) => `<${hex(g)}> <${utf16(used.get(g)!)}>`);
      blocks.push(`${rows.length} beginbfchar\n${rows.join('\n')}\nendbfchar`);
    }
    const unicode = stream(
      '',
      Buffer.from(
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n' +
          '/CMapType 2 def /CMapName /Text def\n' +
          `1 begincodespacerange <0000> <ffff> endcodespacerange\n${blocks.join('\n')}\n` +
          'endcmap end end',
      ),
    );
    return add(
      `<</Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H ` +
        `/DescendantFonts [${child} 0 R] /ToUnicode ${unicode} 0 R>>`,
    );
  }
}

const utf16 = (text: string) => Buffer.from(text, 'utf16le').swap16().toString('hex');

function embedImage(
  image: DocumentImage,
  stream: (dictionary: string, data: Buffer, packed?: boolean) => number,
): number {
  const facts = (w: number, h: number, space: string) =>
    `/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /BitsPerComponent 8 /ColorSpace /${space}`;
  if (image.type === 'image/jpeg') {
    const bytes = Buffer.from(image.bytes);
    const space = { 1: 'DeviceGray', 4: 'DeviceCMYK' }[jpegFrame(bytes)?.components ?? 3];
    // CMYK pictures from design programs store the inverse of each ink.
    const inverse = space === 'DeviceCMYK' ? ' /Decode [1 0 1 0 1 0 1 0]' : '';
    return stream(
      `${facts(image.width, image.height, space ?? 'DeviceRGB')}${inverse} /Filter /DCTDecode`,
      bytes,
      true,
    );
  }
  const { width, height, rgb, alpha } = decodePng(image.bytes);
  const mask = alpha ? ` /SMask ${stream(facts(width, height, 'DeviceGray'), alpha)} 0 R` : '';
  return stream(facts(width, height, 'DeviceRGB') + mask, rgb);
}
