import { describe, expect, it } from 'vitest';
import { localeCookie } from '../../src/i18n/locale';
import { deviceLabel, passwordErrorField } from '../../src/lib/account';

describe('account security (T-SEC-007)', () => {
  it('labels a device by browser and platform only', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
      ),
    ).toBe('Edge · Windows');
    expect(
      deviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari · iOS');
    expect(deviceLabel('dp-app (Android)')).toBe('Android');
    expect(deviceLabel('node')).toBeNull();
    expect(deviceLabel(null)).toBeNull();
  });

  it('points each refusal of a password change at its field', () => {
    expect(passwordErrorField('INVALID_CREDENTIALS')).toBe('current');
    expect(passwordErrorField('WEAK_PASSWORD')).toBe('new');
    expect(passwordErrorField('RATE_LIMITED')).toBe('form');
  });

  it('marks the language cookie Secure over HTTPS only (ASVS 3.3.1)', () => {
    expect(localeCookie('en', true)).toBe(
      '__Host-dp_lang=en; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
    );
    expect(localeCookie('ar', false)).toBe('dp_lang=ar; Path=/; Max-Age=31536000; SameSite=Lax');
  });
});
