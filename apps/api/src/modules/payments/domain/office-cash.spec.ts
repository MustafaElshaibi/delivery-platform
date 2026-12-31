import {
  assertOfficeCashAllowed,
  flowOf,
  OFFICE_CASH_TYPES,
  transferLimit,
  type TransferLimitFigures,
} from './office-cash.js';

const figures = (over: Partial<TransferLimitFigures> = {}): TransferLimitFigures => ({
  moneyMinor: 100_000n,
  owedMinor: 30_000n,
  resultMinor: 40_000n,
  transferredOutMinor: 0n,
  notThereMinor: 0n,
  ...over,
});

describe('company transfer limit (D-173g)', () => {
  it('is the smaller of the money nobody is owed and the earnings not yet sent', () => {
    expect(transferLimit(figures())).toBe(40_000n);
    expect(transferLimit(figures({ owedMinor: 90_000n }))).toBe(10_000n);
    expect(transferLimit(figures({ transferredOutMinor: 25_000n }))).toBe(15_000n);
    expect(transferLimit(figures({ notThereMinor: 5_000n }))).toBe(35_000n);
  });

  it('is never below zero and never above either bound (every combination)', () => {
    const values = [-50n, 0n, 1n, 999n, 10n ** 14n];
    for (const moneyMinor of values) {
      for (const owedMinor of values) {
        for (const resultMinor of values) {
          for (const transferredOutMinor of values) {
            for (const notThereMinor of values) {
              const f = {
                moneyMinor,
                owedMinor,
                resultMinor,
                transferredOutMinor,
                notThereMinor,
              };
              const limit = transferLimit(f);
              expect(limit >= 0n).toBe(true);
              if (limit > 0n) {
                expect(limit <= moneyMinor - owedMinor).toBe(true);
                expect(limit <= resultMinor - transferredOutMinor - notThereMinor).toBe(true);
              }
            }
          }
        }
      }
    }
  });
});

describe('office cash flows and the production gate', () => {
  it('every type has a flow; a review or reversal takes its parent’s', () => {
    for (const type of OFFICE_CASH_TYPES) {
      expect(flowOf(type, 'BANK_DEPOSIT')).toBeTruthy();
    }
    expect(flowOf('SHORTAGE_RESOLUTION', 'OFFICE_COUNT')).toBe('officeCounts');
    expect(flowOf('REVERSAL', 'BANK_CHARGE')).toBe('bankCharges');
  });

  it('is refused in production until the deployment allows it', () => {
    expect(() =>
      assertOfficeCashAllowed({ NODE_ENV: 'production', OFFICE_CASH_PRODUCTION_ENABLED: false }),
    ).toThrow(expect.objectContaining({ code: 'OFFICE_CASH_NOT_APPROVED' }));
    for (const env of [
      { NODE_ENV: 'production', OFFICE_CASH_PRODUCTION_ENABLED: true },
      { NODE_ENV: 'test', OFFICE_CASH_PRODUCTION_ENABLED: false },
    ]) {
      expect(() => assertOfficeCashAllowed(env)).not.toThrow();
    }
  });
});
