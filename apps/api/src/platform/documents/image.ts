import { inflateSync } from 'node:zlib';

/** Size of a PNG or JPEG image, or null when the bytes are neither. */
export function imageSize(
  bytes: Uint8Array,
): { type: 'image/png' | 'image/jpeg'; width: number; height: number } | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length > 33 && b.readUInt32BE(0) === 0x89504e47) {
    return { type: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  const frame = jpegFrame(b);
  return frame && { type: 'image/jpeg', width: frame.width, height: frame.height };
}

/** The start-of-frame segment of a JPEG. */
export function jpegFrame(b: Buffer): { width: number; height: number; components: number } | null {
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  let at = 2;
  while (at + 9 < b.length && b[at] === 0xff) {
    const marker = b[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      return {
        height: b.readUInt16BE(at + 5),
        width: b.readUInt16BE(at + 7),
        components: b[at + 9]!,
      };
    }
    at += 2 + b.readUInt16BE(at + 2);
  }
  return null;
}

export interface Pixels {
  width: number;
  height: number;
  rgb: Buffer;
  /** One byte a pixel, or null when nothing is see-through. */
  alpha: Buffer | null;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Adam7: start x, start y, step x, step y of each pass. */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** Decodes a PNG (every colour type, depth and interlacing) to 8-bit RGB and alpha. */
export function decodePng(bytes: Uint8Array): Pixels {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let palette: Buffer = Buffer.alloc(0);
  let clear: Buffer | null = null;
  const packed: Buffer[] = [];
  let head: Buffer | undefined;
  while (at + 12 <= b.length) {
    const length = b.readUInt32BE(at);
    const type = b.toString('latin1', at + 4, at + 8);
    const data = b.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') head = data;
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') clear = data;
    else if (type === 'IDAT') packed.push(data);
    else if (type === 'IEND') break;
    at += length + 12;
  }
  if (!head) throw new Error('PNG without a header');
  const [width, height] = [head.readUInt32BE(0), head.readUInt32BE(4)];
  const [depth, colour, interlaced] = [head[8]!, head[9]!, head[12] === 1];
  const channels = CHANNELS[colour];
  if (!channels) throw new Error('PNG colour type');
  const raw = inflateSync(Buffer.concat(packed));
  const rgb = Buffer.alloc(width * height * 3);
  const alpha = Buffer.alloc(width * height, 255);
  const top = 2 ** depth - 1;
  const clearSamples =
    clear && colour !== 3
      ? Array.from({ length: channels }, (_, i) => clear!.readUInt16BE(i * 2))
      : null;
  const bytesPerPixel = Math.max(1, (channels * depth) >> 3);

  let from = 0;
  for (const [x0, y0, dx, dy] of interlaced ? PASSES : [[0, 0, 1, 1] as const]) {
    const columns = Math.ceil((width - x0) / dx);
    const rows = Math.ceil((height - y0) / dy);
    if (columns <= 0 || rows <= 0) continue;
    const stride = Math.ceil((columns * channels * depth) / 8);
    let above: Buffer = Buffer.alloc(stride);
    for (let row = 0; row < rows; row++) {
      const line = unfilter(
        raw[from]!,
        raw.subarray(from + 1, from + 1 + stride),
        above,
        bytesPerPixel,
      );
      from += stride + 1;
      above = line;
      for (let column = 0; column < columns; column++) {
        const sample = (channel: number) => {
          const n = column * channels + channel;
          if (depth === 16) return line.readUInt16BE(n * 2);
          if (depth === 8) return line[n]!;
          const bit = n * depth;
          return (line[bit >> 3]! >> (8 - depth - (bit & 7))) & top;
        };
        const p = (y0 + row * dy) * width + x0 + column * dx;
        const byte = (value: number) => Math.round((value * 255) / top);
        if (colour === 3) {
          const index = sample(0);
          palette.copy(rgb, p * 3, index * 3, index * 3 + 3);
          alpha[p] = clear?.[index] ?? 255;
          continue;
        }
        const grey = colour === 0 || colour === 4;
        for (let i = 0; i < 3; i++) rgb[p * 3 + i] = byte(sample(grey ? 0 : i));
        if (colour === 4 || colour === 6) alpha[p] = byte(sample(channels - 1));
        else if (clearSamples?.every((s, i) => s === sample(i))) alpha[p] = 0;
      }
    }
  }
  return { width, height, rgb, alpha: alpha.every((a) => a === 255) ? null : alpha };
}

function unfilter(filter: number, line: Buffer, above: Buffer, step: number): Buffer {
  const out = Buffer.from(line);
  for (let i = 0; i < out.length; i++) {
    const left = i >= step ? out[i - step]! : 0;
    const up = above[i] ?? 0;
    const corner = i >= step ? (above[i - step] ?? 0) : 0;
    let guess = 0;
    if (filter === 1) guess = left;
    else if (filter === 2) guess = up;
    else if (filter === 3) guess = (left + up) >> 1;
    else if (filter === 4) {
      const p = left + up - corner;
      const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      guess = a <= b && a <= c ? left : b <= c ? up : corner;
    }
    out[i] = (out[i]! + guess) & 255;
  }
  return out;
}

/** The size that fits a box and keeps the image's shape. */
export function fitInside(
  image: { width: number; height: number },
  box: { width: number; height: number },
) {
  const scale = Math.min(box.width / image.width, box.height / image.height);
  return { width: image.width * scale, height: image.height * scale };
}
