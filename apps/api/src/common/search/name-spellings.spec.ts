import { nameSpellings } from './name-spellings.js';

describe('nameSpellings', () => {
  it('looks for what was typed first', () => {
    expect(nameSpellings('Crater')).toEqual(['Crater']);
    expect(nameSpellings('احمد')[0]).toBe('احمد');
  });

  it.each([
    ['احمد', 'أحمد'],
    ['حمزه', 'حمزة'],
    ['ليلي', 'ليلى'],
    ['الاهدل', 'الأهدل'],
    ['احمد الاهدل', 'أحمد الأهدل'],
  ])('finds %s written as %s', (typed, written) => {
    expect(nameSpellings(typed)).toContain(written);
  });

  it('keeps letters inside a word, and the article, as typed', () => {
    expect(nameSpellings('سالم')).toEqual(['سالم']);
    expect(nameSpellings('الحبيشي')).toEqual(['الحبيشي', 'الحبيشى']);
  });

  it('stays bounded for a long text', () => {
    const typed = Array.from({ length: 12 }, () => 'اوه').join(' ');
    const found = nameSpellings(typed);
    expect(found.length).toBeLessThanOrEqual(32);
    expect(found[0]).toBe(typed);
  });
});
