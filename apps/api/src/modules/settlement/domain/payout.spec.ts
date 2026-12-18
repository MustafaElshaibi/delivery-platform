import fc from 'fast-check';
import { maskedDetails, normaliseDetails } from './destination.js';
import { approvalHash, derivedStatementStatus, PAYOUT_STATUSES, statusPath } from './payout.js';
import { STATEMENT_STATUSES, type StatementStatus } from './statement.js';

/** The edges the database trigger allows between payout-family statuses. */
const EDGES: Record<string, StatementStatus[]> = {
  APPROVED: ['PAYOUT_PROCESSING', 'PAID'],
  PAYOUT_PROCESSING: ['APPROVED', 'PAID', 'PARTIALLY_PAID', 'PAYOUT_FAILED', 'PAYOUT_UNKNOWN'],
  PAYOUT_UNKNOWN: ['PAYOUT_PROCESSING'],
  PAYOUT_FAILED: ['PAYOUT_PROCESSING'],
  PARTIALLY_PAID: ['PAYOUT_PROCESSING'],
};

const base = {
  payableMinor: 100n,
  receivableMinor: 0n,
  paidMinor: 0n,
  collectedMinor: 0n,
};

describe('derivedStatementStatus (§4.1 precedence)', () => {
  it.each([
    [{ ...base, paidMinor: 100n, payouts: ['SUCCEEDED'] as const }, 'PAID'],
    [{ ...base, payouts: ['PROCESSING', 'UNKNOWN'] as const }, 'PAYOUT_UNKNOWN'],
    [{ ...base, payouts: ['FAILED', 'PREPARED'] as const }, 'PAYOUT_PROCESSING'],
    [{ ...base, paidMinor: 40n, payouts: ['SUCCEEDED', 'FAILED'] as const }, 'PAYOUT_FAILED'],
    [{ ...base, paidMinor: 40n, payouts: ['SUCCEEDED', 'CANCELLED'] as const }, 'PARTIALLY_PAID'],
    [{ ...base, payouts: ['REJECTED'] as const }, 'APPROVED'],
  ])('%#', (input, expected) => {
    expect(derivedStatementStatus(input)).toBe(expected);
  });

  it('every change a payout can cause follows allowed edges only', () => {
    const current = fc.constantFrom(
      'APPROVED',
      'PAYOUT_PROCESSING',
      'PARTIALLY_PAID',
      'PAYOUT_FAILED',
      'PAYOUT_UNKNOWN',
    ) as fc.Arbitrary<StatementStatus>;
    const next = fc.record({
      paidMinor: fc.bigInt({ min: 0n, max: 100n }),
      payouts: fc.array(fc.constantFrom(...PAYOUT_STATUSES), { minLength: 1, maxLength: 4 }),
    });
    fc.assert(
      fc.property(current, next, (from, n) => {
        const target = derivedStatementStatus({ ...base, ...n });
        // Reachable from where a transition starts: a live payout means PROCESSING or UNKNOWN.
        if (from !== 'PAYOUT_PROCESSING' && from !== 'PAYOUT_UNKNOWN') return;
        let at: StatementStatus = from;
        for (const step of statusPath(from, target)) {
          expect(EDGES[at]).toContain(step);
          at = step;
        }
        expect(at).toBe(target);
      }),
      { numRuns: 1000 },
    );
    expect(Object.keys(EDGES).every((s) => STATEMENT_STATUSES.includes(s as never))).toBe(true);
  });
});

describe('approval hash and destinations', () => {
  const terms = {
    payoutId: 'p',
    partyType: 'MERCHANT',
    partyId: 'm',
    marketId: 'k',
    currency: 'YER',
    method: 'CASH',
    amountMinor: 300n,
    allocations: [
      { statementId: 'b', amountMinor: 200n },
      { statementId: 'a', amountMinor: 100n },
    ],
    destinationId: 'd',
    destinationVersion: 1,
  };

  it('ignores allocation order and changes with any term', () => {
    const hash = approvalHash(terms);
    expect(approvalHash({ ...terms, allocations: [...terms.allocations].reverse() })).toBe(hash);
    expect(approvalHash({ ...terms, destinationVersion: 2 })).not.toBe(hash);
    expect(approvalHash({ ...terms, destinationId: 'e' })).not.toBe(hash);
    expect(approvalHash({ ...terms, amountMinor: 301n })).not.toBe(hash);
  });

  it('normalises numbers and shows only the last four', () => {
    const bank = normaliseDetails('BANK_TRANSFER', {
      name: ' Sara ',
      bankName: 'Bank',
      accountNumber: '12 34-56 78',
      phone: '+967770000000',
    });
    expect(bank).toEqual({
      details: { name: 'Sara', bankName: 'Bank', accountNumber: '12345678' },
    });
    expect(maskedDetails('BANK_TRANSFER', { name: 'x', accountNumber: '12345678' })).toBe(
      '••••5678',
    );
    expect(maskedDetails('CASH', { name: 'Sara' })).toBe('••••');
    expect(normaliseDetails('BANK_TRANSFER', { name: 'Sara' })).toHaveProperty('problems');
  });
});
