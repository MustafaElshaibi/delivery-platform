import { randomBytes } from 'node:crypto';

/**
 * UUIDv7 ids whose order is the order of the array: the 12 bits after the timestamp carry the
 * position. For rows that must be told apart by position, such as the entries of one posting.
 */
export function orderedUuids(count: number, now = Date.now()): string[] {
  if (count > 0xfff) throw new RangeError('too many ids for one batch');
  const time = now.toString(16).padStart(12, '0');
  return Array.from({ length: count }, (_, index) => {
    const random = randomBytes(8);
    random[0] = (random[0]! & 0x3f) | 0x80; // RFC 9562 variant
    const tail = random.toString('hex');
    const position = index.toString(16).padStart(3, '0');
    return `${time.slice(0, 8)}-${time.slice(8)}-7${position}-${tail.slice(0, 4)}-${tail.slice(4)}`;
  });
}
