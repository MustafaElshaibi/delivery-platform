import { DELIVERY_STATUSES } from './delivery-state.js';
import {
  decideTracking,
  roundCoordinate,
  straightLineMetersTo,
  type TrackedDelivery,
  type TrackingRules,
} from './tracking.js';

const now = new Date('2026-01-01T12:00:00Z');
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);
const rules: TrackingRules = {
  enabled: true,
  visibleFrom: 'EN_ROUTE',
  maxAgeSeconds: 60,
  decimals: 4,
};
const delivery: TrackedDelivery = {
  status: 'EN_ROUTE',
  courierId: 'c',
  assignmentCurrent: true,
  custodySince: ago(600),
  otherAssignments: 0,
};
const fix = { lat: 12.779712345, lng: 45.036787654, recordedAt: ago(10), receivedAt: ago(9) };
const base = { rules, orderOpen: true, delivery, fix, now };

describe('decideTracking', () => {
  it('shows the rounded position of a fresh fix while on the way', () => {
    expect(decideTracking(base)).toEqual({
      state: 'ON_THE_WAY',
      position: { lat: 12.7797, lng: 45.0368, recordedAt: ago(10) },
    });
  });

  it('shows a position in no status but those the policy names', () => {
    for (const visibleFrom of ['EN_ROUTE', 'PICKED_UP'] as const) {
      const shown = DELIVERY_STATUSES.filter(
        (status) =>
          decideTracking({
            ...base,
            rules: { ...rules, visibleFrom },
            delivery: { ...delivery, status },
          }).position !== null,
      );
      expect(shown).toEqual(visibleFrom === 'EN_ROUTE' ? ['EN_ROUTE'] : ['PICKED_UP', 'EN_ROUTE']);
    }
  });

  it('says ENDED for an ended delivery or a closed order, NOT_STARTED before', () => {
    for (const status of ['DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED'] as const) {
      expect(decideTracking({ ...base, delivery: { ...delivery, status } }).state).toBe('ENDED');
    }
    for (const status of ['PENDING', 'SEARCHING', 'ASSIGNED', 'AT_STORE', 'PICKED_UP'] as const) {
      expect(decideTracking({ ...base, delivery: { ...delivery, status } }).state).toBe(
        'NOT_STARTED',
      );
    }
    expect(decideTracking({ ...base, orderOpen: false }).state).toBe('ENDED');
    expect(decideTracking({ ...base, delivery: null }).state).toBe('NOT_STARTED');
  });

  it.each([
    ['the policy is off', { rules: { ...rules, enabled: false } }],
    ['there is no fix', { fix: null }],
    ['the fix is as old as the limit', { fix: { ...fix, recordedAt: ago(60) } }],
    ['the fix was taken before custody began', { delivery: { ...delivery, custodySince: ago(5) } }],
    ['the fix arrived before custody began', { fix: { ...fix, receivedAt: ago(700) } }],
    ['custody has no known start', { delivery: { ...delivery, custodySince: null } }],
    ['the courier holds another delivery', { delivery: { ...delivery, otherAssignments: 1 } }],
    ['the assignment is not current', { delivery: { ...delivery, assignmentCurrent: false } }],
    ['there is no courier', { delivery: { ...delivery, courierId: null } }],
  ])('shows nothing when %s', (_, change) => {
    expect(decideTracking({ ...base, ...change })).toEqual({
      state: 'UNAVAILABLE',
      position: null,
    });
  });

  it('shows nothing within the concealed radius of the pickup point', () => {
    const at = (north: number) => ({
      point: { lat: fix.lat + north, lng: fix.lng },
      withinMeters: 1000,
    });
    expect(decideTracking({ ...base, conceal: at(0.008) })).toEqual({
      state: 'NOT_STARTED',
      position: null,
    });
    expect(decideTracking({ ...base, conceal: at(0.01) }).position).not.toBeNull();
    expect(decideTracking({ ...base, conceal: null }).position).not.toBeNull();
  });

  it('rounds, and measures the straight line from the rounded point', () => {
    expect(roundCoordinate(-1.23456789, 3)).toBe(-1.235);
    expect(straightLineMetersTo({ lat: 0, lng: 0 }, { lat: 0.001, lng: 0 })).toBe(111);
  });
});
