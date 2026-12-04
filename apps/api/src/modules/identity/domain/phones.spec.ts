import { normalizePhone } from './identifiers.js';
import { assertAcceptablePassword } from './password-policy.js';
import { PHONE_COUNTRIES } from './phone-countries.js';

describe('international phones (T-GEO-009)', () => {
  it('reads a national number in the selected country, else the default region', () => {
    expect(normalizePhone('0501234567', 'YE', 'SA')).toBe('+966501234567');
    expect(normalizePhone('771234567', 'YE')).toBe('+967771234567');
    expect(normalizePhone('+966501234567', 'YE', 'YE')).toBe('+966501234567');
  });

  it('refuses an unknown country', () => {
    expect(() => normalizePhone('771234567', 'YE', 'ZZ')).toThrow('not valid');
  });

  it('keeps the national number out of passwords whatever its length', () => {
    expect(() => assertAcceptablePassword('xx33123456xx', ['+97433123456'])).toThrow('policy');
  });

  it('lists countries with dialling codes and both names', () => {
    expect(PHONE_COUNTRIES.find((c) => c.code === 'YE')).toEqual({
      code: 'YE',
      dialCode: '967',
      nameEn: 'Yemen',
      nameAr: 'اليمن',
    });
    expect(PHONE_COUNTRIES.length).toBeGreaterThan(200);
  });
});
