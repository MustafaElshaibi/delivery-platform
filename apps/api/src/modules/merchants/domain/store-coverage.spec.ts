import {
  coverageIssues,
  distanceMeters,
  hasCoverage,
  servingArea,
  type StoreCoverage,
} from './store-coverage.js';

const store = { cityId: 'aden', location: { lat: 12.78, lng: 45.03 } };
const point = { lat: 12.79, lng: 45.03 }; // about 1.1 km north
const small = { areaId: 'crater', cityId: 'aden' };
const large = { areaId: 'aden-all', cityId: 'aden' };
const other = { areaId: 'lahj-1', cityId: 'lahj' };

const cover = (c: Partial<StoreCoverage>): StoreCoverage => ({
  mode: 'SELECTED_AREAS',
  includedAreaIds: [],
  excludedAreaIds: [],
  maxDistanceMeters: null,
  ...c,
});

describe('branch coverage (T-GEO-008)', () => {
  it('a new branch (selected areas, none chosen) serves nobody and cannot be opened', () => {
    const c = cover({});
    expect(hasCoverage(c)).toBe(false);
    expect(servingArea(c, store, point, [small, large])).toBeNull();
  });

  it('city-wide serves the most specific area of its own city, minus exclusions', () => {
    const c = cover({ mode: 'CITY_WIDE' });
    expect(hasCoverage(c)).toBe(true);
    expect(servingArea(c, store, point, [small, large])).toEqual(small);
    // Excluding the small area falls back to the larger one; excluding both refuses.
    expect(
      servingArea({ ...c, excludedAreaIds: ['crater'] }, store, point, [small, large]),
    ).toEqual(large);
    expect(
      servingArea({ ...c, excludedAreaIds: ['crater', 'aden-all'] }, store, point, [small, large]),
    ).toBeNull();
  });

  it('never serves through another city, even city-wide', () => {
    expect(servingArea(cover({ mode: 'CITY_WIDE' }), store, point, [other])).toBeNull();
    expect(servingArea(cover({ includedAreaIds: ['lahj-1'] }), store, point, [other])).toBeNull();
  });

  it('selected areas serve only the chosen ones', () => {
    const c = cover({ includedAreaIds: ['aden-all'] });
    expect(servingArea(c, store, point, [small, large])).toEqual(large);
    expect(servingArea(c, store, point, [small])).toBeNull();
  });

  it('a maximum distance applies on top of the areas', () => {
    const c = cover({ mode: 'CITY_WIDE', maxDistanceMeters: 1000 });
    expect(servingArea(c, store, point, [small])).toBeNull(); // ~1.1 km away
    expect(servingArea({ ...c, maxDistanceMeters: 1500 }, store, point, [small])).toEqual(small);
  });

  it('measures distance on the Earth (one degree of latitude ≈ 111 km)', () => {
    expect(distanceMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toMatchObject({
      kind: 'STRAIGHT_LINE',
      approximate: true,
      meters: expect.closeTo(111_195, -2),
    });
    expect(distanceMeters(store.location, store.location).meters).toBe(0);
  });

  it('checks the shape of a setting', () => {
    expect(coverageIssues(cover({ mode: 'CITY_WIDE', excludedAreaIds: ['a'] }))).toEqual([]);
    expect(coverageIssues(cover({ includedAreaIds: ['a', 'a'] }))[0]?.issue).toMatch(/twice/);
    expect(coverageIssues(cover({ mode: 'CITY_WIDE', includedAreaIds: ['a'] }))[0]?.field).toBe(
      'includedAreaIds',
    );
    expect(coverageIssues(cover({ excludedAreaIds: ['a'] }))[0]?.field).toBe('excludedAreaIds');
    expect(coverageIssues(cover({ maxDistanceMeters: 50 }))[0]?.field).toBe('maxDistanceMeters');
    expect(coverageIssues(cover({ maxDistanceMeters: 2.5 }))[0]?.field).toBe('maxDistanceMeters');
  });
});
