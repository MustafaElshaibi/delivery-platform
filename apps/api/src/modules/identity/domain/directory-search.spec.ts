import { escapeLike, parseDirectorySearch } from './directory-search.js';

describe('directory search', () => {
  it('reads digits as the end of a phone number, in either digit set', () => {
    expect(parseDirectorySearch(' 4567 ')).toEqual({ kind: 'phoneSuffix', value: '4567' });
    expect(parseDirectorySearch('+967 770-123')).toEqual({
      kind: 'phoneSuffix',
      value: '967770123',
    });
    expect(parseDirectorySearch('٤٥٦٧')).toEqual({ kind: 'phoneSuffix', value: '4567' });
    expect(parseDirectorySearch('۴۵۶۷')).toEqual({ kind: 'phoneSuffix', value: '4567' });
  });

  it('tells emails from names', () => {
    expect(parseDirectorySearch('Sara@Example')).toEqual({ kind: 'email', value: 'sara@example' });
    expect(parseDirectorySearch('سارة')).toEqual({ kind: 'text', value: 'سارة' });
  });

  it('refuses searches that would match nearly everyone', () => {
    expect(() => parseDirectorySearch('123')).toThrow('too short');
    expect(() => parseDirectorySearch('a')).toThrow('too short');
    expect(parseDirectorySearch('  ')).toBeNull();
  });

  it('escapes LIKE wildcards', () => {
    expect(escapeLike('a_%\\')).toBe('a\\_\\%\\\\');
  });
});
