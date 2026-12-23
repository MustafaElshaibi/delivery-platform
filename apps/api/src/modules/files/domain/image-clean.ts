/**
 * Image cleaning (T-CATALOG-003). Pure: no NestJS, Prisma or image library.
 *
 * Every uploaded image is rewritten before it is stored:
 *  - metadata that can identify people or places is removed (EXIF with GPS and camera serials,
 *    XMP, IPTC, comments, PNG text chunks);
 *  - what the picture needs to look right is kept (JPEG orientation as a minimal EXIF, colour
 *    profiles, transparency, gamma);
 *  - its real dimensions are read, and images too large to show safely are refused.
 * Pixels are not decoded or re-compressed; resizing and thumbnails need an image library
 * (recorded as follow-up in ADR-0022).
 */

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp';

/** Largest side and largest pixel count accepted (a 48-megapixel phone photo is 8000×6000). */
export const MAX_IMAGE_SIDE = 8192;
export const MAX_IMAGE_PIXELS = 50_000_000;

export type CleanResult =
  { ok: true; bytes: Uint8Array; width: number; height: number } | { ok: false; reason: string };

const unreadable: CleanResult = { ok: false, reason: 'image could not be read' };

export function cleanImage(
  bytes: Uint8Array,
  type: ImageType,
  maxSide = MAX_IMAGE_SIDE,
): CleanResult {
  let result: CleanResult;
  try {
    result =
      type === 'image/jpeg'
        ? cleanJpeg(bytes)
        : type === 'image/png'
          ? cleanPng(bytes)
          : cleanWebp(bytes);
  } catch {
    return unreadable;
  }
  if (!result.ok) return result;
  const { width, height } = result;
  if (width < 1 || height < 1) return unreadable;
  if (width > maxSide || height > maxSide || width * height > MAX_IMAGE_PIXELS) {
    return {
      ok: false,
      reason: `image is larger than ${maxSide} pixels on a side or ${MAX_IMAGE_PIXELS} pixels`,
    };
  }
  return result;
}

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u32be = (b: Uint8Array, i: number) =>
  ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const u32le = (b: Uint8Array, i: number) =>
  (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)) + b[i + 3]! * 0x1000000;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

// ── JPEG ────────────────────────────────────────────────────────────────────

/** APP segments kept: APP0 (JFIF), APP2 (ICC colour profile), APP14 (Adobe colour transform). */
const KEEP_APP = new Set([0xe0, 0xe2, 0xee]);
/** Start-of-frame markers (they carry the dimensions); C4, C8 and CC are not frames. */
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function cleanJpeg(b: Uint8Array): CleanResult {
  if (b[0] !== 0xff || b[1] !== 0xd8) return unreadable;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let orientation: number | null = null;
  let width = 0;
  let height = 0;
  let i = 2;
  let insertAt = 1; // after SOI, or after APP0 when present
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return unreadable;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (marker === 0xd9) break; // EOI before SOS
    const length = u16be(b, i + 2);
    if (length < 2 || i + 2 + length > b.length) return unreadable;
    const segment = b.subarray(i, i + 2 + length);
    if (marker === 0xda) {
      // Start of scan: the compressed picture follows; copy the rest unchanged.
      parts.push(b.subarray(i));
      break;
    }
    if (SOF.has(marker)) {
      height = u16be(b, i + 5);
      width = u16be(b, i + 7);
    }
    if (marker === 0xe1) {
      orientation ??= exifOrientation(b.subarray(i + 4, i + 2 + length));
    } else if (marker >= 0xe0 && marker <= 0xef) {
      if (KEEP_APP.has(marker)) {
        parts.push(segment);
        if (marker === 0xe0) insertAt = parts.length;
      }
    } else if (marker !== 0xfe) {
      parts.push(segment); // tables, frame header, restart interval… (COM is dropped)
    }
    i += 2 + length;
  }
  if (!width || !height || parts.length < 2) return unreadable;
  if (orientation !== null && orientation !== 1) {
    parts.splice(insertAt, 0, minimalExif(orientation));
  }
  return { ok: true, bytes: concat(parts), width, height };
}

/** The orientation tag (1–8) of an EXIF block (`Exif\0\0` + TIFF), or null. */
function exifOrientation(app1: Uint8Array): number | null {
  const sig = [0x45, 0x78, 0x69, 0x66, 0, 0];
  if (!sig.every((v, k) => app1[k] === v)) return null; // XMP or other APP1
  const t = app1.subarray(6);
  const little = t[0] === 0x49 && t[1] === 0x49;
  if (!little && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  const r16 = (i: number) => (little ? u16le(t, i) : u16be(t, i));
  const r32 = (i: number) => (little ? u32le(t, i) : u32be(t, i));
  const ifd = r32(4);
  if (ifd + 2 > t.length) return null;
  const count = r16(ifd);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > t.length) return null;
    if (r16(e) === 0x0112) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** An APP1 segment with only the orientation tag (big-endian TIFF, one IFD entry). */
function minimalExif(orientation: number): Uint8Array {
  const tiff = [
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0x00,
    0x00,
    0x00,
    0x08, // header, IFD0 at 8
    0x00,
    0x01, // one entry
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    orientation,
    0x00,
    0x00, // SHORT
    0x00,
    0x00,
    0x00,
    0x00, // no next IFD
  ];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const length = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, length >> 8, length & 0xff, ...body]);
}

// ── PNG ─────────────────────────────────────────────────────────────────────

/** Chunks kept: critical ones and those that change how pixels look. Text, time, EXIF go. */
const KEEP_PNG = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'pHYs',
]);

function cleanPng(b: Uint8Array): CleanResult {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  let width = 0;
  let height = 0;
  let ended = false;
  while (i + 12 <= b.length) {
    const length = u32be(b, i);
    const end = i + 12 + length;
    if (end > b.length) return unreadable;
    const type = String.fromCharCode(b[i + 4]!, b[i + 5]!, b[i + 6]!, b[i + 7]!);
    if (type === 'IHDR') {
      width = u32be(b, i + 8);
      height = u32be(b, i + 12);
    }
    if (KEEP_PNG.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') {
      ended = true;
      break;
    }
  }
  if (!ended || !width || !height) return unreadable;
  return { ok: true, bytes: concat(parts), width, height };
}

// ── WebP ────────────────────────────────────────────────────────────────────

function cleanWebp(b: Uint8Array): CleanResult {
  if (b.length < 20) return unreadable;
  const parts: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let i = 12;
  const end = Math.min(b.length, 8 + u32le(b, 4));
  while (i + 8 <= end) {
    const type = String.fromCharCode(b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!);
    const size = u32le(b, i + 4);
    const next = i + 8 + size + (size % 2); // chunks are padded to even sizes
    if (i + 8 + size > end) return unreadable;
    const data = b.subarray(i + 8, i + 8 + size);
    if (type === 'VP8X' && size >= 10) {
      width = u24le(data, 4) + 1;
      height = u24le(data, 7) + 1;
      const chunk = b.slice(i, Math.min(next, end));
      chunk[8] = chunk[8]! & ~0x0c; // clear the EXIF (0x08) and XMP (0x04) flags
      parts.push(chunk);
    } else if (type === 'VP8 ' && size >= 10 && !width) {
      if (data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return unreadable;
      width = u16le(data, 6) & 0x3fff;
      height = u16le(data, 8) & 0x3fff;
      parts.push(b.subarray(i, Math.min(next, end)));
    } else if (type === 'VP8L' && size >= 5 && !width) {
      if (data[0] !== 0x2f) return unreadable;
      const bits = u32le(data, 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
      parts.push(b.subarray(i, Math.min(next, end)));
    } else if (type !== 'EXIF' && type !== 'XMP ') {
      parts.push(b.subarray(i, Math.min(next, end)));
    }
    i = next;
  }
  if (!width || !height) return unreadable;
  const body = concat(parts);
  const header = new Uint8Array(12);
  header.set(b.subarray(0, 4), 0); // RIFF
  const riffSize = body.byteLength + 4;
  header.set(
    [riffSize & 0xff, (riffSize >> 8) & 0xff, (riffSize >> 16) & 0xff, (riffSize >>> 24) & 0xff],
    4,
  );
  header.set(b.subarray(8, 12), 8); // WEBP
  return { ok: true, bytes: concat([header, body]), width, height };
}
