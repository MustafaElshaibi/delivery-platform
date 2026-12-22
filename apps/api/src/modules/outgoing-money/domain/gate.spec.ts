import { fingerprint, holdCauses } from './gate.js';

const open = {
  currentIdentity: '1:1:10',
  confirmedIdentity: '1:1:10',
  manualHold: false,
  unconfirmedIsOpen: false,
};

describe('outgoing money gate rules', () => {
  it('is open for the confirmed database without a hold', () => {
    expect(holdCauses(open)).toEqual([]);
  });

  it.each(['1:2:10', '2:1:10', '1:1:11'])('holds a different identity %s everywhere', (current) => {
    for (const unconfirmedIsOpen of [false, true]) {
      expect(holdCauses({ ...open, currentIdentity: current, unconfirmedIsOpen })).toEqual([
        'DATABASE_IDENTITY_CHANGED',
      ]);
    }
  });

  it('holds a database nobody confirmed, except in development and test', () => {
    const fresh = { ...open, confirmedIdentity: null };
    expect(holdCauses(fresh)).toEqual(['DATABASE_IDENTITY_UNCONFIRMED']);
    expect(holdCauses({ ...fresh, unconfirmedIsOpen: true })).toEqual([]);
  });

  it('adds a manual hold to any other cause', () => {
    expect(holdCauses({ ...open, manualHold: true })).toEqual(['MANUAL_HOLD']);
    expect(holdCauses({ ...open, confirmedIdentity: '9:9:9', manualHold: true })).toEqual([
      'DATABASE_IDENTITY_CHANGED',
      'MANUAL_HOLD',
    ]);
  });

  it('shows only a short fingerprint', () => {
    expect(fingerprint('1:1:10')).toMatch(/^[0-9a-f]{12}$/);
    expect(fingerprint('1:1:10')).not.toBe(fingerprint('1:2:10'));
  });
});
