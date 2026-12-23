import { describe, expect, it } from 'vitest';
import { pictureProblem } from '../../src/lib/picture';

const MiB = 1024 * 1024;

describe('picture checks before upload (T-MERCHANT-008)', () => {
  it('holds the size of each purpose', () => {
    const logo = { type: 'image/png', size: 2 * MiB };
    expect(pictureProblem('STORE_LOGO', logo)).toBeNull();
    expect(pictureProblem('STORE_LOGO', { ...logo, size: logo.size + 1 })).toBe('size');
    expect(pictureProblem('STORE_COVER', { ...logo, size: 5 * MiB })).toBeNull();
    expect(pictureProblem('PRODUCT_IMAGE', { ...logo, size: 5 * MiB + 1 })).toBe('size');
  });

  it('accepts only PNG, JPEG and WebP', () => {
    for (const type of ['image/svg+xml', 'application/pdf', '']) {
      expect(pictureProblem('STORE_COVER', { type, size: 10 })).toBe('type');
    }
  });
});
