import { describe, expect, it } from 'vitest';
import { connectionResultText, healthText } from '../../src/lib/payment-connection';

const en = (text: string) => text;
const ar = (_: string, text: string) => text;

describe('the result of a payment connection test', () => {
  it('has its own words for each result, in both languages', () => {
    const results = ['OK', 'CREDENTIALS_MISSING', 'CREDENTIALS_REFUSED', 'UNAVAILABLE'];
    for (const label of [en, ar]) {
      expect(new Set(results.map((r) => connectionResultText(r, label))).size).toBe(4);
    }
  });

  it('never reads an unknown answer as a working or a refused key', () => {
    expect(connectionResultText('NEW', en)).toBe(connectionResultText('UNAVAILABLE', en));
    expect(healthText('NEW', en)).toBe('Not tested');
    expect(healthText('HEALTHY', en)).toBe('Working');
    expect(healthText('FAILING', en)).toBe('Not working');
  });
});
