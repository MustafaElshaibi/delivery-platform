/**
 * Arabic text for a page (PDF): letters joined by their neighbours, and the visual order of mixed
 * Arabic and Latin text. Word and Excel do both themselves.
 */

/** Presentation forms per letter: isolated, final, initial, medial. Two forms: joins before only. */
const FORMS = new Map<number, readonly number[]>();
{
  // U+FE80..U+FEF4 lists the letters in order, each with two or four forms.
  const two = 'آأؤإاةدذرزوى';
  let at = 0xfe80;
  for (const letter of 'ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىي') {
    const count = letter === 'ء' ? 1 : two.includes(letter) ? 2 : 4;
    FORMS.set(
      letter.codePointAt(0)!,
      Array.from({ length: count }, (_, i) => at + i),
    );
    at += count;
  }
}
/** Lam with an alef after it is one glyph: isolated, final. */
const LAM = 0x644;
const LAM_ALEF = new Map<number, readonly [number, number]>([
  [0x622, [0xfef5, 0xfef6]],
  [0x623, [0xfef7, 0xfef8]],
  [0x625, [0xfef9, 0xfefa]],
  [0x627, [0xfefb, 0xfefc]],
]);
const TATWEEL = 0x640;
/** Letters of neighbouring languages that the report font draws with the closest Arabic one. */
const CLOSEST = new Map<number, number>([
  [0x6a9, 0x643],
  [0x6cc, 0x649],
  [0x6c1, 0x647],
  [0x6be, 0x647],
]);

export const isMark = (c: number) =>
  (c >= 0x610 && c <= 0x61a) ||
  (c >= 0x64b && c <= 0x65f) ||
  c === 0x670 ||
  (c >= 0x6d6 && c <= 0x6ed) ||
  (c >= 0x300 && c <= 0x36f);
const joinsAfter = (c: number | undefined) =>
  c !== undefined && (c === TATWEEL || FORMS.get(c)?.length === 4);
const joinsBefore = (c: number | undefined) =>
  c !== undefined && (c === TATWEEL || (FORMS.get(c)?.length ?? 0) > 1);

export interface ShapedChar {
  /** The code point of the glyph to draw. */
  glyph: number;
  /** The text it stands for. */
  text: string;
  rtl: boolean;
}

/** Joined forms, in reading order. */
export function joinLetters(points: readonly number[]): Omit<ShapedChar, 'rtl'>[] {
  const letters = points.map((c) => CLOSEST.get(c) ?? c);
  const beside = (from: number, step: 1 | -1) => {
    let i = from + step;
    while (i >= 0 && i < letters.length && isMark(letters[i]!)) i += step;
    return i;
  };
  const out: Omit<ShapedChar, 'rtl'>[] = [];
  const taken = new Set<number>();
  letters.forEach((c, i) => {
    if (taken.has(i)) return;
    const text = String.fromCodePoint(points[i]!);
    const forms = FORMS.get(c);
    if (!forms) {
      out.push({ glyph: c, text });
      return;
    }
    const before = joinsAfter(letters[beside(i, -1)]) && !taken.has(beside(i, -1));
    const nextAt = beside(i, 1);
    const alef = c === LAM ? LAM_ALEF.get(letters[nextAt] ?? 0) : undefined;
    if (alef) {
      taken.add(nextAt);
      out.push({
        glyph: before ? alef[1] : alef[0],
        text: text + String.fromCodePoint(points[nextAt]!),
      });
      return;
    }
    const after = forms.length === 4 && joinsBefore(letters[nextAt]);
    const form =
      forms.length === 1 ? 0 : before && forms.length > 1 ? (after ? 3 : 1) : after ? 2 : 0;
    out.push({ glyph: forms[form]!, text });
  });
  return out;
}

// ─── Visual order (Unicode Bidirectional Algorithm, one paragraph, no explicit marks) ───────────

type Bidi = 'L' | 'R' | 'AL' | 'EN' | 'AN' | 'ES' | 'ET' | 'CS' | 'NSM' | 'ON';

/** Unseen marks that hold a figure or a date together inside Arabic text. */
const LEFT_MARK = 0x200e;
const RIGHT_MARK = 0x200f;
/** A figure, a date or a code kept in its own order inside a sentence of either direction. */
export const keepOrder = (text: string) => `\u200e${text}\u200e`;
/** A sentence of Arabic that begins with a date or a code: it still runs from right to left. */
export const rightToLeft = (text: string) => `\u200f${text}`;

function classOf(c: number): Bidi {
  if (c === LEFT_MARK) return 'L';
  if (c === RIGHT_MARK) return 'R';
  if (isMark(c)) return 'NSM';
  if (c >= 0x30 && c <= 0x39) return 'EN';
  if ((c >= 0x660 && c <= 0x669) || c === 0x66b || c === 0x66c) return 'AN';
  if (c === 0x2b || c === 0x2d || c === 0x2212) return 'ES';
  if (c === 0x23 || c === 0x24 || c === 0x25 || c === 0x66a || (c >= 0x20a0 && c <= 0x20cf)) {
    return 'ET';
  }
  if (c === 0x2c || c === 0x2e || c === 0x2f || c === 0x3a || c === 0xa0) return 'CS';
  if (c >= 0x590 && c <= 0x5ff) return 'R';
  if ((c >= 0x600 && c <= 0x8ff && c !== 0x60c) || (c >= 0xfb50 && c <= 0xfefc)) return 'AL';
  if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0xc0 && c < 0x2000)) {
    return c === 0xd7 || c === 0xf7 || c === 0x60c ? 'ON' : 'L';
  }
  return 'ON';
}

const MIRRORED = new Map(
  ['()', '[]', '{}', '<>', '«»'].flatMap((pair) => {
    const [a, b] = [pair.codePointAt(0)!, pair.codePointAt(1)!];
    return [
      [a, b],
      [b, a],
    ] as [number, number][];
  }),
);

/** Where each bracket opens and closes, in the order they open. */
function bracketPairs(points: readonly number[]): [number, number][] {
  const waiting: { closing: number; at: number }[] = [];
  const pairs: [number, number][] = [];
  points.forEach((c, i) => {
    if (c === 0x28 || c === 0x5b || c === 0x7b) waiting.push({ closing: MIRRORED.get(c)!, at: i });
    const match = waiting.findLastIndex((w) => w.closing === c);
    if (match < 0) return;
    pairs.push([waiting[match]!.at, i]);
    waiting.length = match;
  });
  return pairs.sort((a, b) => a[0] - b[0]);
}

/** Embedding level of each character: rules W1–W7, N1–N2 and I1–I2. */
function levels(points: readonly number[], base: 0 | 1): number[] {
  const own: 'L' | 'R' = base === 1 ? 'R' : 'L';
  const t: Bidi[] = points.map(classOf);
  let strong: Bidi = own;
  let previous: Bidi = own;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === 'NSM') t[i] = previous; // W1
    if (t[i] === 'EN' && strong === 'AL') t[i] = 'AN'; // W2
    if (t[i] === 'L' || t[i] === 'R' || t[i] === 'AL') strong = t[i]!;
    previous = t[i]!;
  }
  for (let i = 0; i < t.length; i++) {
    const [a, b] = [t[i - 1], t[i + 1]];
    if (t[i] === 'AL')
      t[i] = 'R'; // W3
    else if (t[i] === 'ES' && a === 'EN' && b === 'EN')
      t[i] = 'EN'; // W4
    else if (t[i] === 'CS' && a === b && (a === 'EN' || a === 'AN')) t[i] = a;
  }
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== 'ET') continue; // W5
    let end = i;
    while (t[end] === 'ET') end++;
    const near = t[i - 1] === 'EN' || t[end] === 'EN';
    for (; i < end; i++) t[i] = near ? 'EN' : 'ON';
  }
  strong = own;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === 'ES' || t[i] === 'CS') t[i] = 'ON'; // W6
    if (t[i] === 'EN' && strong === 'L') t[i] = 'L'; // W7
    if (t[i] === 'L' || t[i] === 'R') strong = t[i]!;
  }
  const side = (x: Bidi | undefined): 'L' | 'R' => (x === undefined ? own : x === 'L' ? 'L' : 'R');
  for (const [open, close] of bracketPairs(points)) {
    if (t[open] !== 'ON' || t[close] !== 'ON') continue; // N0
    const inside = t.slice(open + 1, close).filter((x) => x !== 'ON');
    if (inside.length === 0) continue;
    const before = t.slice(0, open).findLast((x) => x !== 'ON');
    const facing = inside.some((x) => side(x) === own) ? own : side(before);
    t[open] = facing;
    t[close] = facing;
  }
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== 'ON') continue; // N1, N2
    let end = i;
    while (t[end] === 'ON') end++;
    const [a, b] = [side(t[i - 1]), side(t[end])];
    for (; i < end; i++) t[i] = a === b ? a : own;
  }
  return t.map((x) => (base === 0 ? (x === 'L' ? 0 : x === 'R' ? 1 : 2) : x === 'R' ? 1 : 2));
}

/** The direction of a text by its first strong letter, as `dir="auto"` decides it. */
export function directionOf(text: string, otherwise: 'rtl' | 'ltr'): 'rtl' | 'ltr' {
  for (const ch of text) {
    const type = classOf(ch.codePointAt(0)!);
    if (type === 'L') return 'ltr';
    if (type === 'R' || type === 'AL') return 'rtl';
  }
  return otherwise;
}

/** One line of text as glyphs from left to right. */
export function visualLine(text: string, direction: 'rtl' | 'ltr'): ShapedChar[] {
  const points = Array.from(text, (ch) => ch.codePointAt(0)!);
  const level = levels(points, direction === 'rtl' ? 1 : 0);
  // Each run of one level is shaped on its own, then the runs are put in order (rule L2).
  const runs: { level: number; chars: ShapedChar[] }[] = [];
  for (let i = 0; i < points.length;) {
    let end = i;
    while (end < points.length && level[end] === level[i]) end++;
    const rtl = level[i]! % 2 === 1;
    const chars = joinLetters(points.slice(i, end)).map((c) => ({
      ...c,
      glyph: rtl ? (MIRRORED.get(c.glyph) ?? c.glyph) : c.glyph,
      rtl,
    }));
    runs.push({ level: level[i]!, chars: rtl ? marksAfter(chars.reverse()) : chars });
    i = end;
  }
  for (let l = Math.max(0, ...level); l >= 1; l--) {
    for (let i = 0; i < runs.length; i++) {
      if (runs[i]!.level < l) continue;
      let end = i;
      while (end < runs.length && runs[end]!.level >= l) end++;
      runs.splice(i, end - i, ...runs.slice(i, end).reverse());
      i = end;
    }
  }
  return runs.flatMap((r) =>
    r.chars.filter((c) => c.glyph !== LEFT_MARK && c.glyph !== RIGHT_MARK),
  );
}

/** After reversing, a vowel mark stands before its letter; marks are drawn over the letter. */
function marksAfter(chars: ShapedChar[]): ShapedChar[] {
  const out: ShapedChar[] = [];
  let marks: ShapedChar[] = [];
  for (const c of chars) {
    if (isMark(c.glyph)) marks.push(c);
    else {
      out.push(c, ...marks);
      marks = [];
    }
  }
  return [...out, ...marks];
}
