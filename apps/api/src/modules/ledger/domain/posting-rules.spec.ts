import { DomainError } from '../../../common/errors/domain-error.js';
import {
  MAX_AMOUNT_MINOR,
  MAX_POSTING_LINES,
  type PostingLine,
  reversalLines,
  samePostingLines,
  signedBalance,
  validateAccountSpec,
  validatePosting,
} from './posting-rules.js';

const A = '0190a1b2-0000-7000-8000-000000000001';
const B = '0190a1b2-0000-7000-8000-000000000002';
const C = '0190a1b2-0000-7000-8000-000000000003';

const line = (over: Partial<PostingLine> = {}): PostingLine => ({
  accountId: A,
  direction: 'DEBIT',
  amountMinor: 1_000n,
  currency: 'YER',
  ...over,
});

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return undefined;
}

describe('validatePosting', () => {
  it('accepts a balanced two-line posting', () => {
    expect(() =>
      validatePosting([line(), line({ accountId: B, direction: 'CREDIT' })]),
    ).not.toThrow();
  });

  it('accepts split lines that balance in total', () => {
    expect(() =>
      validatePosting([
        line({ amountMinor: 1_500n }),
        line({ accountId: B, direction: 'CREDIT', amountMinor: 1_000n }),
        line({ accountId: C, direction: 'CREDIT', amountMinor: 500n }),
      ]),
    ).not.toThrow();
  });

  it('requires at least two lines and caps the count', () => {
    expect(codeOf(() => validatePosting([line()]))).toBe('LEDGER_POSTING_TOO_SHORT');
    const many = Array.from({ length: MAX_POSTING_LINES + 1 }, () => line());
    expect(codeOf(() => validatePosting(many))).toBe('LEDGER_POSTING_TOO_LONG');
  });

  it('rejects zero, negative and out-of-range amounts', () => {
    for (const amountMinor of [0n, -1n, MAX_AMOUNT_MINOR + 1n]) {
      expect(
        codeOf(() =>
          validatePosting([line({ amountMinor }), line({ accountId: B, direction: 'CREDIT' })]),
        ),
      ).toBe('LEDGER_INVALID_LINE');
    }
  });

  it('rejects non-bigint amounts (no floating point money)', () => {
    const bad = { ...line(), amountMinor: 10 as unknown as bigint };
    expect(codeOf(() => validatePosting([bad, line({ accountId: B, direction: 'CREDIT' })]))).toBe(
      'LEDGER_INVALID_LINE',
    );
  });

  it('rejects bad currency codes and account ids', () => {
    expect(
      codeOf(() => validatePosting([line({ currency: 'yer' }), line({ direction: 'CREDIT' })])),
    ).toBe('LEDGER_INVALID_LINE');
    expect(
      codeOf(() => validatePosting([line({ accountId: 'x' }), line({ direction: 'CREDIT' })])),
    ).toBe('LEDGER_INVALID_LINE');
  });

  it('rejects an unbalanced posting', () => {
    const err = (() => {
      try {
        validatePosting([line(), line({ accountId: B, direction: 'CREDIT', amountMinor: 999n })]);
      } catch (e) {
        return e as DomainError;
      }
      return undefined;
    })();
    expect(err?.code).toBe('LEDGER_UNBALANCED');
    expect(err?.kind).toBe('RULE_VIOLATION');
    expect(err?.details).toEqual([{ field: 'YER', issue: 'debits 1000 ≠ credits 999' }]);
  });

  it('checks balance per currency, not across currencies', () => {
    // 1000 YER debit vs 1000 USD credit: numerically equal, but two unbalanced currencies.
    expect(
      codeOf(() =>
        validatePosting([line(), line({ accountId: B, direction: 'CREDIT', currency: 'USD' })]),
      ),
    ).toBe('LEDGER_UNBALANCED');
    expect(() =>
      validatePosting([
        line(),
        line({ accountId: B, direction: 'CREDIT' }),
        line({ accountId: C, currency: 'USD', amountMinor: 5n }),
        line({ accountId: A, currency: 'USD', amountMinor: 5n, direction: 'CREDIT' }),
      ]),
    ).not.toThrow();
  });

  it('keeps exact precision beyond Number.MAX_SAFE_INTEGER', () => {
    const big = 9_007_199_254_740_993n; // not representable as a JS number
    expect(() =>
      validatePosting([
        line({ amountMinor: big }),
        line({ accountId: B, direction: 'CREDIT', amountMinor: big }),
      ]),
    ).not.toThrow();
    expect(
      codeOf(() =>
        validatePosting([
          line({ amountMinor: big }),
          line({ accountId: B, direction: 'CREDIT', amountMinor: big - 1n }),
        ]),
      ),
    ).toBe('LEDGER_UNBALANCED');
  });
});

describe('reversal and replay helpers', () => {
  it('reversalLines flips every direction and keeps amounts', () => {
    const lines = [line(), line({ accountId: B, direction: 'CREDIT' })];
    expect(reversalLines(lines)).toEqual([
      line({ direction: 'CREDIT' }),
      line({ accountId: B, direction: 'DEBIT' }),
    ]);
    expect(() => validatePosting(reversalLines(lines))).not.toThrow();
  });

  it('samePostingLines ignores order but not content', () => {
    const a = [line(), line({ accountId: B, direction: 'CREDIT' })];
    expect(samePostingLines(a, [...a].reverse())).toBe(true);
    expect(samePostingLines(a, [line(), line({ accountId: C, direction: 'CREDIT' })])).toBe(false);
    expect(
      samePostingLines(a, [
        line({ amountMinor: 2n }),
        line({ accountId: B, direction: 'CREDIT', amountMinor: 2n }),
      ]),
    ).toBe(false);
    expect(samePostingLines(a, [...a, line()])).toBe(false);
  });

  it('signedBalance follows the normal side', () => {
    expect(signedBalance('DEBIT', 700n, 200n)).toBe(500n);
    expect(signedBalance('CREDIT', 700n, 200n)).toBe(-500n);
  });
});

describe('validateAccountSpec', () => {
  const spec = {
    code: 'cash.in_custody',
    ownerType: 'COURIER' as const,
    ownerId: A,
    currency: 'YER',
    marketId: '0190a1b2-0000-7000-8000-0000000000aa',
    normalSide: 'DEBIT' as const,
  };

  it('accepts owned and platform accounts', () => {
    expect(() => validateAccountSpec(spec)).not.toThrow();
    expect(() =>
      validateAccountSpec({ ...spec, ownerType: 'PLATFORM', ownerId: null }),
    ).not.toThrow();
  });

  it('rejects bad codes, currencies and owner combinations', () => {
    for (const bad of [
      { ...spec, code: 'Cash' },
      { ...spec, code: 'x' },
      { ...spec, currency: 'YE' },
      { ...spec, marketId: 'not-a-market' },
      { ...spec, ownerId: null },
      { ...spec, ownerType: 'PLATFORM' as const },
      { ...spec, ownerId: 'not-a-uuid' },
    ]) {
      expect(codeOf(() => validateAccountSpec(bad))).toBe('LEDGER_INVALID_ACCOUNT');
    }
  });
});
