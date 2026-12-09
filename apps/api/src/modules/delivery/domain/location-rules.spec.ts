import { clampRecordedAt, classifyFix, haversineDistance } from './location-rules.js';

const now = new Date('2026-11-25T12:00:00Z');
const at = (msAgo: number) => new Date(now.getTime() - msAgo);
const CRATER = { lat: 12.7797, lng: 45.0367 };

describe('Courier location plausibility', () => {
  it('measures straight-line distance', () => {
    // 0.01° latitude ≈ 1.11 km
    expect(
      haversineDistance(CRATER, { lat: CRATER.lat + 0.01, lng: CRATER.lng }).meters / 1000,
    ).toBeCloseTo(1.112, 2);
    expect(haversineDistance(CRATER, CRATER).meters).toBe(0);
  });

  it('accepts a fresh first fix and plausible movement', () => {
    expect(classifyFix({ ...CRATER, recordedAt: at(5_000) }, null, now)).toBeNull();
    const previous = { ...CRATER, recordedAt: at(60_000) };
    // ~1.1 km in 55 s ≈ 73 km/h
    expect(
      classifyFix(
        { lat: CRATER.lat + 0.01, lng: CRATER.lng, recordedAt: at(5_000) },
        previous,
        now,
      ),
    ).toBeNull();
  });

  it('flags points older than 2 minutes, or not newer than the last usable one', () => {
    expect(classifyFix({ ...CRATER, recordedAt: at(121_000) }, null, now)).toBe('STALE');
    const previous = { ...CRATER, recordedAt: at(10_000) };
    expect(classifyFix({ ...CRATER, recordedAt: at(20_000) }, previous, now)).toBe('STALE');
  });

  it('flags jumps faster than 150 km/h', () => {
    const previous = { ...CRATER, recordedAt: at(60_000) };
    // ~5.6 km in 55 s ≈ 364 km/h
    expect(
      classifyFix(
        { lat: CRATER.lat + 0.05, lng: CRATER.lng, recordedAt: at(5_000) },
        previous,
        now,
      ),
    ).toBe('IMPLAUSIBLE_SPEED');
  });

  it('rejects fixes from a clock far in the future and clamps small skew', () => {
    expect(classifyFix({ ...CRATER, recordedAt: at(-60_000) }, null, now)).toBe('FUTURE');
    expect(classifyFix({ ...CRATER, recordedAt: at(-10_000) }, null, now)).toBeNull();
    expect(clampRecordedAt(at(-10_000), now)).toEqual(now);
    expect(clampRecordedAt(at(5_000), now)).toEqual(at(5_000));
  });
});
