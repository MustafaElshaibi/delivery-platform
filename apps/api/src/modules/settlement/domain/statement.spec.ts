import { contentHash, type HashedLine } from './hash.js';
import { normalisationLines } from './normalise.js';
import { effectOf, invariantDifference, PARTY_VISIBLE_STATUSES, totalsOf } from './statement.js';

describe('statement totals (settlement-lifecycle §4.3)', () => {
  const entry = (effectMinor: bigint) => ({ lineType: 'ENTRY' as const, effectMinor });
  const carried = (effectMinor: bigint) => ({ lineType: 'BROUGHT_FORWARD' as const, effectMinor });

  it('counts credit as owed to the party and debit as owed to the platform', () => {
    expect(effectOf('CREDIT', 208207n)).toBe(208207n);
    expect(effectOf('DEBIT', 98210n)).toBe(-98210n);
  });

  it('separates brought forward from the period and splits the net by sign', () => {
    // §4.5 week 2: 208207 − 98210 carried onto the 83207 left of week 1.
    expect(totalsOf([carried(83207n), entry(208207n), entry(-98210n)])).toEqual({
      broughtForwardMinor: 83207n,
      periodNetMinor: 109997n,
      netMinor: 193204n,
      payableMinor: 193204n,
      receivableMinor: 0n,
    });
    expect(totalsOf([entry(15000n), entry(-36793n)])).toMatchObject({
      netMinor: -21793n,
      payableMinor: 0n,
      receivableMinor: 21793n,
    });
    expect(totalsOf([])).toMatchObject({ netMinor: 0n, payableMinor: 0n, receivableMinor: 0n });
  });

  it('keeps amounts beyond 2^53 exact', () => {
    const big = 9_007_199_254_740_993n;
    expect(totalsOf([entry(big), entry(1n)]).netMinor).toBe(big + 1n);
  });

  it('reports the invariant difference', () => {
    const parts = {
      ledgerMinor: 193204n,
      openOutstandingMinor: 83207n,
      draftPeriodNetMinor: 109997n,
      unclaimedMinor: 0n,
    };
    expect(invariantDifference(parts)).toBe(0n);
    expect(invariantDifference({ ...parts, unclaimedMinor: 5n })).toBe(-5n);
  });

  it('never shows a party a statement that can still change', () => {
    for (const status of ['DRAFT', 'PENDING_APPROVAL', 'VOIDED'] as const) {
      expect(PARTY_VISIBLE_STATUSES).not.toContain(status);
    }
    expect(PARTY_VISIBLE_STATUSES).toContain('APPROVED');
  });
});

describe('normalisation (settlement-lifecycle §4.4)', () => {
  // payable P = Cr − Dr, receivable R = Dr − Cr; after the offset one of them is zero.
  const after = (p: bigint, r: bigint) => {
    let payable = p;
    let receivable = r;
    for (const line of normalisationLines(p, r)) {
      const signed = line.side === 'CREDIT' ? line.amountMinor : -line.amountMinor;
      if (line.code === 'merchant_payable') payable += signed;
      else receivable -= signed;
    }
    return { payable, receivable };
  };

  it.each([
    ['net ≥ 0, r > 0', 15000n, 10000n, { payable: 5000n, receivable: 0n }],
    ['net ≥ 0, r < 0', 15000n, -2000n, { payable: 17000n, receivable: 0n }],
    ['net < 0, p > 0', 15000n, 36793n, { payable: 0n, receivable: 21793n }],
    ['net < 0, p < 0', -5000n, 1000n, { payable: 0n, receivable: 6000n }],
  ])('%s moves the position into one account', (_name, p, r, expected) => {
    expect(after(p, r)).toEqual(expected);
    const lines = normalisationLines(p, r);
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.amountMinor > 0n)).toBe(true);
    expect(new Set(lines.map((l) => l.side)).size).toBe(2);
  });

  it('posts nothing when only one account holds the position', () => {
    expect(normalisationLines(15000n, 0n)).toEqual([]);
    expect(normalisationLines(0n, 21793n)).toEqual([]);
    expect(normalisationLines(0n, 0n)).toEqual([]);
  });
});

describe('content hash', () => {
  const line = (lineNo: number, over: Partial<HashedLine> = {}): HashedLine => ({
    lineNo,
    lineType: 'ENTRY',
    ledgerEntryId: `entry-${lineNo}`,
    accountCode: 'merchant_payable',
    side: 'CREDIT',
    amountMinor: 100n,
    carriedFromStatementId: null,
    ...over,
  });

  it('is stable, ordered by line number and sensitive to every hashed field', () => {
    const base = contentHash([line(1), line(2)]);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash([line(2), line(1)])).toBe(base);
    for (const change of [
      { ledgerEntryId: 'other' },
      { accountCode: 'merchant_receivable' },
      { side: 'DEBIT' as const },
      { amountMinor: 101n },
      { lineType: 'BROUGHT_FORWARD' as const },
      { carriedFromStatementId: 'statement' },
    ]) {
      expect(contentHash([line(1), line(2, change)])).not.toBe(base);
    }
  });
});
