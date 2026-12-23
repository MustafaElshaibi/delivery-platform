import { escapeLike, searchTerms } from './search-terms.js';

describe('search terms', () => {
  const refused = (text: string) => () => searchTerms(text);

  it('splits into words, each once', () => {
    expect(searchTerms('خبز عربي خبز')).toEqual({ text: 'خبز عربي خبز', words: ['خبز', 'عربي'] });
  });

  it('takes 2 to 60 characters and at most 6 words', () => {
    expect(searchTerms('ab').words).toEqual(['ab']);
    expect(searchTerms('x'.repeat(60)).words).toHaveLength(1);
    expect(searchTerms('a b c d e f').words).toHaveLength(6);
    for (const text of ['', 'a', 'x'.repeat(61), 'a b c d e f g']) {
      expect(refused(text)).toThrow(expect.objectContaining({ code: 'SEARCH_QUERY_INVALID' }));
    }
  });

  it('counts characters, not UTF-16 units', () => {
    expect(refused('🍞')).toThrow();
  });

  it('keeps LIKE signs as plain characters', () => {
    expect(escapeLike('50%_a\\b')).toBe('50\\%\\_a\\\\b');
  });
});
