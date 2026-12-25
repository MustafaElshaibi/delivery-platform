import { asciiSearchText, orderNumberText, parseOrderNumber } from './order-number.js';

describe('order number', () => {
  it('is written as eight digits', () => {
    expect(orderNumberText(48213907)).toBe('48213907');
  });

  it('is read with or without #, spaces and direction marks', () => {
    for (const input of ['48213907', '#48213907', ' # 48213907 ', '\u2066#48213907\u2069']) {
      expect(parseOrderNumber(input)).toBe(48213907);
    }
  });

  it('is read in Arabic-Indic and Extended Arabic-Indic digits', () => {
    expect(parseOrderNumber('#٤٨٢١٣٩٠٧')).toBe(48213907);
    expect(parseOrderNumber('۴۸۲۱۳۹۰۷')).toBe(48213907);
    expect(asciiSearchText('+٩٦٧ ٧٧١')).toBe('+967 771');
  });

  it('refuses anything that is not eight digits', () => {
    for (const input of ['', '#', '4821390', '482139070', '08213907', '4821390a', '##48213907']) {
      expect(parseOrderNumber(input)).toBeNull();
    }
  });
});
