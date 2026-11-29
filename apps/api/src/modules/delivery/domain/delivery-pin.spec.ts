import {
  type ConfirmationSnapshot,
  attemptsLeft,
  handoverState,
  issueRefusal,
  PIN_PATTERN,
  pinHashContext,
  pinRefusal,
  type PinRiskRules,
  pinRequiredFor,
} from './delivery-pin.js';

const OFF: PinRiskRules = { allCashOrders: false, newCustomers: false, failedDeliveriesAtLeast: 0 };

const now = new Date('2026-11-28T12:00:00Z');
const later = new Date('2026-11-28T13:00:00Z');
const earlier = new Date('2026-11-28T11:00:00Z');

function snap(over: Partial<ConfirmationSnapshot>): ConfirmationSnapshot {
  return { status: 'ACTIVE', expiresAt: later, attempts: 0, maxAttempts: 5, ...over };
}

describe('delivery PIN rules (D-025)', () => {
  describe('pinRequiredFor', () => {
    it('online-paid deliveries always need the PIN', () => {
      expect(
        pinRequiredFor({
          paymentMethod: 'ONLINE',
          cashToCollectMinor: 0n,
          cashThresholdMinor: null,
          rules: OFF,
          customer: null,
        }),
      ).toBe(true);
    });

    it('cash deliveries do not, while the market has no threshold (rule off)', () => {
      expect(
        pinRequiredFor({
          paymentMethod: 'CASH',
          cashToCollectMinor: 10n ** 15n,
          cashThresholdMinor: null,
          rules: OFF,
          customer: null,
        }),
      ).toBe(false);
    });

    it('cash at or above the threshold needs it, below does not', () => {
      const at = (cash: bigint) =>
        pinRequiredFor({
          paymentMethod: 'CASH',
          cashToCollectMinor: cash,
          cashThresholdMinor: 500000n,
          rules: OFF,
          customer: null,
        });
      expect(at(499999n)).toBe(false);
      expect(at(500000n)).toBe(true);
      expect(at(500001n)).toBe(true);
    });

    it('a zero threshold means every cash delivery', () => {
      expect(
        pinRequiredFor({
          paymentMethod: 'CASH',
          cashToCollectMinor: 0n,
          cashThresholdMinor: 0n,
          rules: OFF,
          customer: null,
        }),
      ).toBe(true);
    });

    const cash = (rules: Partial<PinRiskRules>, established: boolean, failures: number) =>
      pinRequiredFor({
        paymentMethod: 'CASH',
        cashToCollectMinor: 1000n,
        cashThresholdMinor: null,
        rules: { ...OFF, ...rules },
        customer: { established, customerCausedFailures: failures },
      });

    it('every cash order, when the market says so', () => {
      expect(cash({ allCashOrders: true }, true, 0)).toBe(true);
    });

    it('new customers only when that rule is on', () => {
      expect(cash({ newCustomers: true }, false, 0)).toBe(true);
      expect(cash({ newCustomers: true }, true, 0)).toBe(false);
      expect(cash({}, false, 0)).toBe(false);
    });

    it('prior customer-caused failures from the configured count; 0 is off', () => {
      expect(cash({ failedDeliveriesAtLeast: 2 }, true, 1)).toBe(false);
      expect(cash({ failedDeliveriesAtLeast: 2 }, true, 2)).toBe(true);
      expect(cash({ failedDeliveriesAtLeast: 0 }, true, 9)).toBe(false);
    });

    it('a customer rule without the history is a programming error, not a silent "no"', () => {
      expect(() =>
        pinRequiredFor({
          paymentMethod: 'CASH',
          cashToCollectMinor: 1n,
          cashThresholdMinor: null,
          rules: { ...OFF, newCustomers: true },
          customer: null,
        }),
      ).toThrow(/customer history/);
    });
  });

  describe('handoverState', () => {
    it('maps each status, and an issued code past its expiry is EXPIRED', () => {
      expect(handoverState(snap({ status: 'PENDING', expiresAt: null }), now)).toBe('NOT_ISSUED');
      expect(handoverState(snap({}), now)).toBe('ACTIVE');
      expect(handoverState(snap({ expiresAt: earlier }), now)).toBe('EXPIRED');
      expect(handoverState(snap({ expiresAt: now }), now)).toBe('EXPIRED'); // expiry is exclusive
      expect(handoverState(snap({ status: 'LOCKED', attempts: 5 }), now)).toBe('LOCKED');
      expect(handoverState(snap({ status: 'CONFIRMED' }), now)).toBe('CONFIRMED');
      expect(handoverState(snap({ status: 'SUPERSEDED' }), now)).toBe('NOT_ISSUED');
    });
  });

  it('attemptsLeft never goes below zero', () => {
    expect(attemptsLeft(snap({ attempts: 2 }))).toBe(3);
    expect(attemptsLeft(snap({ attempts: 5 }))).toBe(0);
    expect(attemptsLeft(snap({ attempts: 9 }))).toBe(0);
  });

  it('only an active, unexpired code can be compared (and so cost an attempt)', () => {
    expect(pinRefusal('ACTIVE')).toBeNull();
    expect(pinRefusal('CONFIRMED')).toBeNull();
    expect(pinRefusal('NOT_ISSUED')).toBe('PIN_NOT_ISSUED');
    expect(pinRefusal('EXPIRED')).toBe('PIN_EXPIRED');
    expect(pinRefusal('LOCKED')).toBe('PIN_LOCKED');
  });

  it('the customer can get a code before the handover and never after a lock', () => {
    const at = (status: ConfirmationSnapshot['status'], issueCount = 0) =>
      issueRefusal({ status, issueCount, maxIssues: 3 });
    expect(at('PENDING')).toBeNull();
    expect(at('ACTIVE', 2)).toBeNull();
    expect(at('LOCKED')).toBe('PIN_LOCKED');
    expect(at('CONFIRMED')).toBe('HANDOVER_ALREADY_CONFIRMED');
    expect(at('SUPERSEDED')).toBe('PIN_NOT_AVAILABLE');
  });

  it('re-issuing stops at the limit fixed on the confirmation', () => {
    expect(issueRefusal({ status: 'ACTIVE', issueCount: 3, maxIssues: 3 })).toBe('PIN_ISSUE_LIMIT');
    expect(issueRefusal({ status: 'PENDING', issueCount: 0, maxIssues: 1 })).toBeNull();
  });

  it('codes are exactly six ASCII digits', () => {
    expect(PIN_PATTERN.test('004200')).toBe(true);
    expect(PIN_PATTERN.test('0042')).toBe(false); // the old four-digit codes are refused
    expect(PIN_PATTERN.test('0042001')).toBe(false);
    expect(PIN_PATTERN.test('٠٠٤٢٠٠')).toBe(false); // the apps convert Arabic-Indic digits
  });

  it('binds the hash to the confirmation', () => {
    expect(pinHashContext('a')).not.toBe(pinHashContext('b'));
  });
});
