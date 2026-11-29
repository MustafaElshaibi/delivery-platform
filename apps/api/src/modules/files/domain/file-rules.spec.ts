import { cleanFileName, objectKeyFor, PURPOSES, sniffType } from './file-rules.js';

const bytes = (...b: number[]) => Uint8Array.from(b);

describe('file rules (T-STORAGE-001)', () => {
  it('recognises the accepted types by their own signature, not their name', () => {
    expect(sniffType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe('image/png');
    expect(sniffType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffType(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50))).toBe(
      'image/webp',
    );
    expect(sniffType(new TextEncoder().encode('%PDF-1.7'))).toBe('application/pdf');
  });

  it('refuses everything else, including SVG and HTML posing as images', () => {
    expect(
      sniffType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">')),
    ).toBeNull();
    expect(sniffType(new TextEncoder().encode('<html><script>'))).toBeNull();
    expect(sniffType(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x41, 0x56, 0x49, 0x20))).toBeNull(); // AVI
    expect(sniffType(bytes())).toBeNull();
  });

  it('never accepts SVG for any purpose', () => {
    for (const rules of Object.values(PURPOSES)) {
      expect(rules.contentTypes).not.toContain('image/svg+xml');
    }
  });

  it('keeps only a safe last path segment of the name', () => {
    expect(cleanFileName('../../etc/passwd')).toBe('passwd');
    expect(cleanFileName('C:\\Users\\me\\شعار.png')).toBe('شعار.png');
    expect(cleanFileName('a\u0000b<c>.png')).toBe('abc.png');
    expect(cleanFileName('..')).toBeNull();
    expect(cleanFileName('   ')).toBeNull();
    expect(cleanFileName('x'.repeat(300))?.length).toBe(120);
  });

  it('builds keys only from server values', () => {
    expect(
      objectKeyFor('BRANDING_ASSET', '0190f0e2-1111-7000-8000-000000000001', 'image/webp'),
    ).toBe('branding/0190f0e2-1111-7000-8000-000000000001.webp');
  });
});
