import {
  type AdditionRuleCandidate,
  additionsForResolution,
  selectAdditionRule,
  waitingAddition,
  wholeMinutes,
} from './courier-additions.js';

const AREA = '00000000-0000-0000-0000-0000000000a1';
const CITY = '00000000-0000-0000-0000-0000000000c1';
const MARKET = '00000000-0000-0000-0000-0000000000e1';
const now = new Date('2026-12-06T12:00:00Z');
const ctx = { serviceAreaId: AREA, cityId: CITY, marketId: MARKET };
const opts = { allowFixtures: false };

function rule(over: Partial<AdditionRuleCandidate>): AdditionRuleCandidate {
  return {
    id: `${over.kind ?? 'WAITING_TIME'}-${over.scope ?? 'MARKET'}-${over.version ?? 1}`,
    kind: 'WAITING_TIME',
    scope: 'MARKET',
    scopeId: MARKET,
    version: 1,
    fixedMinor: null,
    perMinuteMinor: 1000n,
    graceMinutes: 10,
    capMinor: null,
    validFrom: new Date('2026-01-01T00:00:00Z'),
    validUntil: null,
    fixture: false,
    ...over,
  };
}

describe('courier addition rule selection (T-DELIVERY-012)', () => {
  it('the delivery zone beats the city, which beats the market, per kind', () => {
    const rules = [
      rule({ scope: 'MARKET', scopeId: MARKET }),
      rule({ scope: 'CITY', scopeId: CITY }),
      rule({ scope: 'SERVICE_AREA', scopeId: AREA }),
      rule({ kind: 'RETURN_TRIP', scope: 'MARKET', scopeId: MARKET, fixedMinor: 5n }),
    ];
    expect(selectAdditionRule(rules, 'WAITING_TIME', ctx, now, opts)?.scope).toBe('SERVICE_AREA');
    expect(selectAdditionRule(rules, 'RETURN_TRIP', ctx, now, opts)?.scope).toBe('MARKET');
    expect(selectAdditionRule(rules, 'FAILED_DELIVERY', ctx, now, opts)).toBeNull();
  });

  it('takes the highest version in force and ignores retired, future and fixture rules', () => {
    const rules = [
      rule({ version: 1 }),
      rule({ version: 2, validFrom: new Date('2026-12-07T00:00:00Z') }),
      rule({ version: 3, validUntil: new Date('2026-12-06T11:00:00Z') }),
      rule({ version: 4, fixture: true }),
    ];
    expect(selectAdditionRule(rules, 'WAITING_TIME', ctx, now, opts)?.version).toBe(1);
    expect(
      selectAdditionRule(rules, 'WAITING_TIME', ctx, now, { allowFixtures: true })?.version,
    ).toBe(4);
  });

  it('is null when nothing is configured: no hidden default', () => {
    expect(selectAdditionRule([], 'WAITING_TIME', ctx, now, opts)).toBeNull();
  });
});

describe('waiting pay', () => {
  const r = { perMinuteMinor: 1000n, graceMinutes: 10, capMinor: null };

  it('counts whole minutes since arrival', () => {
    expect(wholeMinutes(new Date('2026-12-06T12:00:00Z'), new Date('2026-12-06T12:09:59Z'))).toBe(
      9,
    );
    expect(wholeMinutes(new Date('2026-12-06T12:10:00Z'), new Date('2026-12-06T12:00:00Z'))).toBe(
      0,
    );
  });

  it('pays only the minutes beyond the grace period', () => {
    expect(waitingAddition(r, 10).amountMinor).toBe(0n);
    expect(waitingAddition(r, 11)).toMatchObject({ paidMinutes: 1, amountMinor: 1000n });
    expect(waitingAddition(r, 25)).toMatchObject({ paidMinutes: 15, amountMinor: 15000n });
  });

  it('is limited by the cap and says so', () => {
    expect(waitingAddition({ ...r, capMinor: 12000n }, 25)).toMatchObject({
      amountMinor: 12000n,
      capped: true,
    });
    expect(waitingAddition({ ...r, capMinor: 99999n }, 25).capped).toBe(false);
  });

  it('refuses a fractional or negative wait', () => {
    expect(() => waitingAddition(r, 1.5)).toThrow(RangeError);
    expect(() => waitingAddition(r, -1)).toThrow(RangeError);
  });
});

describe('what an incident resolution earns', () => {
  it('a return the courier did not cause earns the failure and the trip back', () => {
    expect(
      additionsForResolution({ resolution: 'RETURNED_TO_STORE', responsibleParty: 'CUSTOMER' }),
    ).toEqual(['FAILED_DELIVERY', 'RETURN_TRIP']);
    expect(
      additionsForResolution({ resolution: 'DISPOSED', responsibleParty: 'MERCHANT' }),
    ).toEqual(['FAILED_DELIVERY']);
  });

  it('nothing when the courier is responsible or nobody is determined', () => {
    for (const responsibleParty of ['COURIER', 'UNDETERMINED'] as const) {
      expect(additionsForResolution({ resolution: 'RETURNED_TO_STORE', responsibleParty })).toEqual(
        [],
      );
    }
  });
});
