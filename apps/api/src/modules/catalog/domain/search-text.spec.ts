import { foldForSearch, searchWords } from './search-text.js';

describe('search text', () => {
  it.each([
    ['بقالة', 'بقاله'],
    ['أحمد', 'احمد'],
    ['مشاوى', 'مشاوي'],
    ['وصّــل', 'وصل'],
    ['٧', '7'],
    ['Zurbian', 'zurbian'],
  ])('folds %s to %s', (text, folded) => {
    expect(foldForSearch(text)).toBe(folded);
  });

  it('splits into distinct words, without the article', () => {
    expect(searchWords('  الشاورما   دجاج دجاج ')).toEqual(['شاورما', 'دجاج']);
    expect(searchWords('الو')).toEqual(['الو']);
    expect(searchWords(' ّ ')).toEqual([]);
  });
});
