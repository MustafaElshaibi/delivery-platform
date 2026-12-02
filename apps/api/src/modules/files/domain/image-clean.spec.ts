import { cleanImage, MAX_IMAGE_SIDE } from './image-clean.js';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const has = (bytes: Uint8Array, text: string) =>
  Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));

function segment(marker: number, body: number[]): number[] {
  const length = body.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...body];
}

/** A JPEG skeleton: JFIF, EXIF (orientation 6, a GPS note), comment, frame, scan. */
function jpeg(opts: { width?: number; height?: number; orientation?: number } = {}): Uint8Array {
  const { width = 640, height = 480, orientation = 6 } = opts;
  const exif = [
    ...ascii('Exif'),
    0,
    0,
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00, // little-endian TIFF, IFD0 at 8
    0x02,
    0x00, // two entries
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    0x25,
    0x88,
    0x04,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00, // GPS IFD pointer
    0x00,
    0x00,
    0x00,
    0x00,
    ...ascii('GPS 15.35N 44.20E'),
  ];
  return Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xe1, exif),
    ...segment(0xfe, ascii('shot at home')),
    ...segment(0xdb, [0, ...new Array(64).fill(1)]),
    ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    0x12,
    0x34,
    0x56,
    0xff,
    0xd9,
  ]);
}

function crcless(type: string, data: number[]): number[] {
  const n = data.length;
  return [
    n >>> 24,
    (n >> 16) & 0xff,
    (n >> 8) & 0xff,
    n & 0xff,
    ...ascii(type),
    ...data,
    0,
    0,
    0,
    0,
  ];
}

function png(width = 2, height = 3): Uint8Array {
  const be = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...crcless('IHDR', [...be(width), ...be(height), 8, 6, 0, 0, 0]),
    ...crcless('tEXt', ascii('Author\0Jane Doe')),
    ...crcless('gAMA', [0, 0, 0xb1, 0x8f]),
    ...crcless('IDAT', [1, 2, 3]),
    ...crcless('IEND', []),
  ]);
}

function webp(): Uint8Array {
  const le32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
  // VP8L: width 100, height 50 → (w-1) | (h-1) << 14
  const bits = 99 | (49 << 14);
  const vp8l = [...ascii('VP8L'), ...le32(5), 0x2f, ...le32(bits), 0];
  const exif = [...ascii('EXIF'), ...le32(6), ...ascii('GPS!!!')];
  const body = [...ascii('WEBP'), ...vp8l, ...exif];
  return Uint8Array.from([...ascii('RIFF'), ...le32(body.length), ...body]);
}

describe('cleanImage (T-CATALOG-003)', () => {
  it('JPEG: drops EXIF, GPS and comments, keeps the orientation and the picture', () => {
    const result = cleanImage(jpeg(), 'image/jpeg');
    if (!result.ok) throw new Error(result.reason);
    expect(result).toMatchObject({ width: 640, height: 480 });
    expect(has(result.bytes, 'GPS')).toBe(false);
    expect(has(result.bytes, 'shot at home')).toBe(false);
    expect(has(result.bytes, 'JFIF')).toBe(true);
    // The minimal EXIF carries only orientation 6.
    const at = Buffer.from(result.bytes).indexOf(Buffer.from([0x01, 0x12, 0x00, 0x03]));
    expect(at).toBeGreaterThan(0);
    expect(result.bytes[at + 9]).toBe(6);
    // The scan data and the end are untouched.
    expect([...result.bytes.subarray(-5)]).toEqual([0x12, 0x34, 0x56, 0xff, 0xd9]);
  });

  it('JPEG: no EXIF is written back when the orientation is normal', () => {
    const result = cleanImage(jpeg({ orientation: 1 }), 'image/jpeg');
    if (!result.ok) throw new Error(result.reason);
    expect(has(result.bytes, 'Exif')).toBe(false);
  });

  it('PNG: drops text chunks and keeps the image chunks', () => {
    const result = cleanImage(png(), 'image/png');
    if (!result.ok) throw new Error(result.reason);
    expect(result).toMatchObject({ width: 2, height: 3 });
    expect(has(result.bytes, 'Jane Doe')).toBe(false);
    expect(has(result.bytes, 'gAMA')).toBe(true);
    expect(has(result.bytes, 'IDAT')).toBe(true);
  });

  it('WebP: drops the EXIF chunk and fixes the container size', () => {
    const result = cleanImage(webp(), 'image/webp');
    if (!result.ok) throw new Error(result.reason);
    expect(result).toMatchObject({ width: 100, height: 50 });
    expect(has(result.bytes, 'GPS')).toBe(false);
    const size = Buffer.from(result.bytes).readUInt32LE(4);
    expect(size).toBe(result.bytes.byteLength - 8);
  });

  it('refuses images too large to show safely, and unreadable ones', () => {
    expect(cleanImage(png(MAX_IMAGE_SIDE + 1, 10), 'image/png').ok).toBe(false);
    expect(cleanImage(png(8000, 8000), 'image/png').ok).toBe(false); // 64 MP
    expect(cleanImage(jpeg({ width: 9000 }), 'image/jpeg').ok).toBe(false);
    expect(cleanImage(jpeg().subarray(0, 30), 'image/jpeg')).toEqual({
      ok: false,
      reason: 'image could not be read',
    });
    expect(cleanImage(png().subarray(0, 40), 'image/png').ok).toBe(false);
  });
});
