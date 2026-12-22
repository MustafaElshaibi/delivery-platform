import {
  type LedgerPosting,
  matchPostings,
  MAX_DIFFERENCES,
  orphanEvent,
  PayoutReportTotals,
  REPORT_KINDS,
  type ReportRecord,
} from './payout-report.js';

const MARKET = 'market-1';
const posting = (id: string, over: Partial<LedgerPosting> = {}): LedgerPosting => ({
  transactionId: id,
  marketId: MARKET,
  kind: 'payout.settled',
  reversal: false,
  sourceId: 'p1',
  occurredAt: new Date('2026-01-01T00:00:00Z'),
  amountMinor: 100n,
  ...over,
});
const record = (over: Partial<ReportRecord> = {}): ReportRecord => ({
  check: 'SETTLED',
  recordId: 'p1',
  stream: 'MERCHANT',
  partyType: 'MERCHANT',
  partyId: 'm1',
  method: 'BANK_TRANSFER',
  valueMinor: 100n,
  ledgerTransactionId: 't1',
  sourceId: 'p1',
  recordedAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
});
const report = (postings: LedgerPosting[], records: ReportRecord[]) => {
  const totals = new PayoutReportTotals();
  for (const event of matchPostings(MARKET, postings, records)) totals.add(event);
  return totals.result();
};

describe('payout report matching', () => {
  it('reads the settlement kinds from the ledger', () => {
    expect(REPORT_KINDS).toEqual([
      'payout.settled',
      'payout.fee',
      'settlement.collection_received',
    ]);
  });

  it('matches a payout, its fee and its return to three postings', () => {
    const result = report(
      [
        posting('t1'),
        posting('t2', { kind: 'payout.fee', amountMinor: 3n }),
        posting('t3', { reversal: true, sourceId: 't1' }),
      ],
      [
        record(),
        record({ check: 'FEE', valueMinor: 3n, ledgerTransactionId: 't2' }),
        record({ check: 'RETURNED', ledgerTransactionId: 't3', sourceId: 't1' }),
      ],
    );
    expect(result.matches).toBe(true);
    expect(result.settled).toEqual([
      {
        stream: 'MERCHANT',
        partyType: 'MERCHANT',
        method: 'BANK_TRANSFER',
        count: 1,
        amountMinor: '100',
        feeMinor: '3',
      },
    ]);
    expect(result.returned).toMatchObject([{ count: 1, amountMinor: '100' }]);
  });

  it.each([
    ['another market', { marketId: 'market-2' }],
    ['another source', { sourceId: 'p2' }],
  ])('does not accept a posting of %s', (_, over) => {
    const result = report([posting('t1', over)], [record()]);
    expect(result).toMatchObject({ matches: false, differences: [{ result: 'NO_RECORD' }] });
  });

  it('flags differing amounts on both sides', () => {
    const result = report([posting('t1', { amountMinor: 99n })], [record()]);
    expect(result.ledgerCheck[0]).toMatchObject({
      reportMinor: '100',
      ledgerMinor: '99',
      matches: false,
    });
    expect(result.differences).toMatchObject([{ result: 'AMOUNT_DIFFERS', recordId: 'p1' }]);
  });

  it('takes a reversed fee or collection from the ledger side of its check', () => {
    const result = report(
      [posting('t9', { kind: 'payout.fee', reversal: true, amountMinor: 3n })],
      [],
    );
    expect(result.ledgerCheck[1]).toMatchObject({ ledgerMinor: '-3', matches: false });
  });

  it('keeps a row without a posting, and caps the listed differences', () => {
    const totals = new PayoutReportTotals();
    for (let i = 0; i <= MAX_DIFFERENCES; i += 1) totals.add(orphanEvent(record()));
    const result = totals.result();
    expect(result.differenceCount).toBe(MAX_DIFFERENCES + 1);
    expect(result.differences).toHaveLength(MAX_DIFFERENCES);
    expect(result.differences[0]).toMatchObject({ result: 'NO_POSTING', ledgerMinor: null });
    expect(result.matches).toBe(false);
  });
});
