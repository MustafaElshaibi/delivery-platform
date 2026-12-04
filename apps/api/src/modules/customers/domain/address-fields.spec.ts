import { addressLine, addressRulesFor, assertAddressFields } from './address-fields.js';

describe('country address fields (T-GEO-009)', () => {
  it('requires governorate, city and district in Yemen, and nothing elsewhere', () => {
    expect(() => assertAddressFields('YE', { region: 'Aden', city: ' ' })).toThrow('required');
    expect(() =>
      assertAddressFields('YE', { region: 'Aden', city: 'Aden', district: 'Crater' }),
    ).not.toThrow();
    expect(() => assertAddressFields('SA', {})).not.toThrow();
    expect(addressRulesFor('YE').map((r) => r.name)).not.toContain('postalCode');
  });

  it('composes one line, and leaves an old address as written', () => {
    expect(addressLine({ region: 'Aden', district: 'Crater', floor: '2' }, 'blue door')).toBe(
      'Aden, Crater, Floor 2 — blue door',
    );
    expect(addressLine({}, 'blue door')).toBe('blue door');
  });
});
