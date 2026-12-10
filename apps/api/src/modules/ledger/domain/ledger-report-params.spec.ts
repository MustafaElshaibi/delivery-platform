import {
  decodeCursor,
  encodeCursor,
  MAX_REPORT_RANGE_DAYS,
  normalBalance,
  validateReportRange,
} from './ledger-report-params.js';

describe('ledger report params', () => {
  const a = new Date('2026-01-01T00:00:00.000Z');
  it('accepts equal and ordered ranges', () => {
    expect(() => validateReportRange(a, a)).not.toThrow();
    expect(() => validateReportRange(a, new Date(a.getTime() + 86_400_000))).not.toThrow();
  });
  it('rejects reversed, invalid and oversized ranges', () => {
    expect(() => validateReportRange(new Date(a.getTime() + 1), a)).toThrow(
      expect.objectContaining({ code: 'LEDGER_REPORT_INVALID_RANGE' }),
    );
    expect(() => validateReportRange(new Date('x'), a)).toThrow();
    expect(() =>
      validateReportRange(a, new Date(a.getTime() + (MAX_REPORT_RANGE_DAYS + 1) * 86_400_000)),
    ).toThrow(expect.objectContaining({ code: 'LEDGER_REPORT_RANGE_TOO_LARGE' }));
  });
  it('round-trips cursors and rejects tampered ones', () => {
    const cursor = { t: '2026-01-01T00:00:00.123Z', id: '0198f3a0-0000-7000-8000-000000000001' };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    for (const bad of ['', 'abc', Buffer.from('{"t":"x","id":"y"}').toString('base64url')])
      expect(() => decodeCursor(bad)).toThrow(
        expect.objectContaining({ code: 'LEDGER_REPORT_INVALID_CURSOR' }),
      );
  });
  it('computes balances above 2^53 exactly', () => {
    const big = 9_007_199_254_740_993n;
    expect(normalBalance('DEBIT', big, 1n)).toBe(9_007_199_254_740_992n);
    expect(normalBalance('CREDIT', 1n, big)).toBe(9_007_199_254_740_992n);
  });
});
