import { describe, expect, it } from 'vitest';
import { recoveryCodeOf } from '../../src/lib/recovery-code';

describe('recoveryCodeOf', () => {
  const code = 'a1b2-c3d4-e5f6-a7b8-c9d0-e1f2-a3b4';

  it('accepts a code however it was typed', () => {
    expect(recoveryCodeOf(` ${code.toUpperCase()} `)).toBe(code);
    expect(recoveryCodeOf(code.replaceAll('-', ''))).toBe(code);
    expect(recoveryCodeOf(code.replaceAll('-', ' '))).toBe(code);
  });

  it('still accepts the short codes issued before', () => {
    expect(recoveryCodeOf('A1B2CD3E4F')).toBe('a1b2c-d3e4f');
  });

  it('refuses anything else', () => {
    for (const input of ['', '123456', code.slice(1), `${code}0`, code.replace('a', 'g')]) {
      expect(recoveryCodeOf(input)).toBeNull();
    }
  });
});
