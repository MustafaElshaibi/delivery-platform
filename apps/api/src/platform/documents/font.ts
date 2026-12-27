import { readFileSync } from 'node:fs';

/**
 * The report font as PDF needs it: which glyph draws a character, how wide it is, and a copy of
 * the font holding only the glyphs a document used. The files in assets/fonts are plain TrueType
 * whose character map also names the joined Arabic forms (assets/fonts/README.md).
 */
export class ReportFont {
  private readonly data: Buffer;
  private readonly tables = new Map<string, { offset: number; length: number }>();
  private readonly glyphs = new Map<number, number>();
  private readonly metrics: number;
  private readonly widths: Buffer;
  private readonly longOffsets: boolean;
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly box: readonly number[];

  constructor(
    readonly name: string,
    file: URL,
  ) {
    this.data = readFileSync(file);
    const count = this.data.readUInt16BE(4);
    for (let i = 0; i < count; i++) {
      const at = 12 + i * 16;
      this.tables.set(this.data.toString('latin1', at, at + 4), {
        offset: this.data.readUInt32BE(at + 8),
        length: this.data.readUInt32BE(at + 12),
      });
    }
    const head = this.table('head');
    this.unitsPerEm = head.readUInt16BE(18);
    this.box = [36, 38, 40, 42].map((at) => head.readInt16BE(at));
    this.longOffsets = head.readInt16BE(50) === 1;
    const hhea = this.table('hhea');
    this.ascent = hhea.readInt16BE(4);
    this.descent = hhea.readInt16BE(6);
    this.metrics = hhea.readUInt16BE(34);
    this.widths = this.table('hmtx');
    this.readCharacters();
  }

  private table(tag: string): Buffer {
    const t = this.tables.get(tag);
    if (!t) throw new Error(`Font table ${tag} is missing`);
    return this.data.subarray(t.offset, t.offset + t.length);
  }

  /** cmap format 4 (every character the report font has is in the basic plane). */
  private readCharacters() {
    const cmap = this.table('cmap');
    let sub = -1;
    for (let i = 0; i < cmap.readUInt16BE(2); i++) {
      const offset = cmap.readUInt32BE(4 + i * 8 + 4);
      if (cmap.readUInt16BE(offset) === 4) sub = offset;
    }
    if (sub < 0) throw new Error('Font has no format 4 character map');
    const segments = cmap.readUInt16BE(sub + 6) / 2;
    const [ends, starts] = [sub + 14, sub + 16 + segments * 2];
    const [deltas, ranges] = [starts + segments * 2, starts + segments * 4];
    for (let s = 0; s < segments; s++) {
      const start = cmap.readUInt16BE(starts + s * 2);
      const end = cmap.readUInt16BE(ends + s * 2);
      const delta = cmap.readUInt16BE(deltas + s * 2);
      const range = cmap.readUInt16BE(ranges + s * 2);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let glyph = c;
        if (range !== 0) glyph = cmap.readUInt16BE(ranges + s * 2 + range + (c - start) * 2);
        if (range === 0 || glyph !== 0) glyph = (glyph + delta) & 0xffff;
        if (glyph !== 0) this.glyphs.set(c, glyph);
      }
    }
  }

  /** 0 is the box drawn for a character the font does not have. */
  glyphOf(point: number): number {
    return this.glyphs.get(point) ?? 0;
  }

  /** Width in font units. */
  advance(glyph: number): number {
    return this.widths.readUInt16BE(Math.min(glyph, this.metrics - 1) * 4);
  }

  /** The middle of a glyph's drawing, for a mark placed over a letter. */
  middle(glyph: number): number {
    const outline = this.outline(glyph);
    return outline.length === 0 ? 0 : (outline.readInt16BE(2) + outline.readInt16BE(6)) / 2;
  }

  private outline(glyph: number): Buffer {
    const loca = this.table('loca');
    const at = (i: number) =>
      this.longOffsets ? loca.readUInt32BE(i * 4) : loca.readUInt16BE(i * 2) * 2;
    return this.table('glyf').subarray(at(glyph), at(glyph + 1));
  }

  /** The glyphs a composite glyph is made of (accented letters). */
  private partsOf(outline: Buffer): number[] {
    if (outline.length === 0 || outline.readInt16BE(0) >= 0) return [];
    const parts: number[] = [];
    let at = 10;
    for (;;) {
      const flags = outline.readUInt16BE(at);
      parts.push(outline.readUInt16BE(at + 2));
      at += flags & 1 ? 8 : 6;
      at += flags & 0x80 ? 8 : flags & 0x40 ? 4 : flags & 8 ? 2 : 0;
      if (!(flags & 0x20)) return parts;
    }
  }

  /** A font file with the outlines of `used` only. Glyph numbers stay as they are. */
  subset(used: Iterable<number>): Buffer {
    const keep = new Set<number>([0]);
    const add = (glyph: number) => {
      if (keep.has(glyph)) return;
      keep.add(glyph);
      this.partsOf(this.outline(glyph)).forEach(add);
    };
    for (const glyph of used) add(glyph);
    const count = this.table('maxp').readUInt16BE(4);
    const loca = Buffer.alloc((count + 1) * 4);
    const outlines: Buffer[] = [];
    let size = 0;
    for (let glyph = 0; glyph < count; glyph++) {
      loca.writeUInt32BE(size, glyph * 4);
      if (!keep.has(glyph)) continue;
      const outline = this.outline(glyph);
      const padded = Buffer.concat([outline, Buffer.alloc((4 - (outline.length % 4)) % 4)]);
      outlines.push(padded);
      size += padded.length;
    }
    loca.writeUInt32BE(size, count * 4);
    const head = Buffer.from(this.table('head'));
    head.writeInt16BE(1, 50);
    const tables: [string, Buffer][] = [
      ['glyf', Buffer.concat(outlines)],
      ['head', head],
      ['hhea', this.table('hhea')],
      ['hmtx', this.table('hmtx')],
      ['loca', loca],
      ['maxp', this.table('maxp')],
      ...(this.tables.has('prep') ? [['prep', this.table('prep')] as [string, Buffer]] : []),
    ];
    return fontFile(tables);
  }
}

function fontFile(tables: [string, Buffer][]): Buffer {
  const power = Math.floor(Math.log2(tables.length));
  const header = Buffer.alloc(12 + tables.length * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(tables.length, 4);
  header.writeUInt16BE(2 ** power * 16, 6);
  header.writeUInt16BE(power, 8);
  header.writeUInt16BE(tables.length * 16 - 2 ** power * 16, 10);
  const parts: Buffer[] = [header];
  let offset = header.length;
  tables.forEach(([tag, data], i) => {
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    const at = 12 + i * 16;
    header.write(tag, at, 'latin1');
    let sum = 0;
    for (let p = 0; p < padded.length; p += 4) sum = (sum + padded.readUInt32BE(p)) >>> 0;
    header.writeUInt32BE(sum, at + 4);
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(data.length, at + 12);
    parts.push(padded);
    offset += padded.length;
  });
  return Buffer.concat(parts);
}

const asset = (file: string) => new URL(`../../../assets/fonts/${file}`, import.meta.url);
let loaded: { regular: ReportFont; bold: ReportFont } | undefined;

/** Read once, at the first PDF. */
export function reportFonts() {
  loaded ??= {
    regular: new ReportFont('ReadexProReport-Regular', asset('ReadexPro-Regular.ttf')),
    bold: new ReportFont('ReadexProReport-Bold', asset('ReadexPro-Bold.ttf')),
  };
  return loaded;
}
