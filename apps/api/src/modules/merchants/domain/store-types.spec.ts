import {
  coarsePoint,
  loosensRegulation,
  missingDocuments,
  STORE_TYPE_CODE,
} from './store-types.js';

describe('store type rules', () => {
  it('rounds a hidden branch to two decimals', () => {
    expect(coarsePoint({ lat: 12.779712, lng: 45.036749 })).toEqual({ lat: 12.78, lng: 45.04 });
    expect(coarsePoint({ lat: -33.00501, lng: -0.00499 })).toEqual({ lat: -33.01, lng: -0 });
  });

  it('names the required documents that have no accepted one', () => {
    expect(missingDocuments(['OWNER_ID', 'FOOD_SAFETY'], ['OWNER_ID', 'OTHER'])).toEqual([
      'FOOD_SAFETY',
    ]);
    expect(missingDocuments([], [])).toEqual([]);
  });

  it.each([
    ['stops being regulated', true, ['OWNER_ID'], false, ['OWNER_ID'], true],
    ['drops a document', true, ['OWNER_ID', 'OTHER'], true, ['OWNER_ID'], true],
    ['adds a document', true, ['OWNER_ID'], true, ['OWNER_ID', 'OTHER'], false],
    ['becomes regulated', false, ['OWNER_ID'], true, [], false],
    ['unregulated drops a document', false, ['OWNER_ID'], false, [], false],
  ])('%s', (_name, was, before, is, after, expected) => {
    expect(
      loosensRegulation(
        { regulated: was, requiredDocuments: before },
        { regulated: is, requiredDocuments: after },
      ),
    ).toBe(expected);
  });

  it('accepts only stable upper-case codes', () => {
    expect(STORE_TYPE_CODE.test('HOME_KITCHEN')).toBe(true);
    for (const bad of ['a', 'A', 'pharmacy', '1SHOP', 'SHOP-1', 'X'.repeat(33)]) {
      expect(STORE_TYPE_CODE.test(bad)).toBe(false);
    }
  });
});
