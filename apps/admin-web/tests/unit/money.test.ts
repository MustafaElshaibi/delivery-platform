import { describe, expect, it } from 'vitest';
import { formatMinor, toMinor } from '../../src/lib/money';

describe('money input (exact minor units, D-003a)', () => {
  it('formats minor units with the currency exponent', () => {
    expect(formatMinor('123456789', 2)).toBe('1,234,567.89');
    expect(formatMinor('5', 2)).toBe('0.05');
    expect(formatMinor('5000', 0)).toBe('5,000');
    expect(formatMinor('1234', 3)).toBe('1.234');
  });

  it('parses typed amounts exactly, refusing too many decimals', () => {
    expect(toMinor('1,234.5', 2)).toBe('123450');
    expect(toMinor('50000', 2)).toBe('5000000');
    expect(toMinor('0.05', 2)).toBe('5');
    expect(toMinor('12.345', 2)).toBeNull();
    expect(toMinor('7', 0)).toBe('7');
    expect(toMinor('7.5', 0)).toBeNull();
    expect(toMinor('-3', 2)).toBeNull();
    expect(toMinor('abc', 2)).toBeNull();
    expect(toMinor('99999999999999999', 0)).toBeNull(); // over 16 digits
  });
});
