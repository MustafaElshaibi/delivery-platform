import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Money rules approved as D-003a (docs/pricing-and-inventory.md#money-rules-d-003a-approved).
 *
 * - Amounts are integer minor units in `bigint`; never floating point.
 * - A persisted amount is unsigned: `0 ≤ amount ≤ MONEY_MAX_MINOR` (10^15). Every operation checks
 *   the range of its result, so an overflow can never reach the database.
 * - An amount belongs to one currency and one market (D-004). Combining different currencies or
 *   markets throws, even when two markets share a currency code.
 * - Rates are integer basis points; percentages round half-up once.
 * - Allocation uses the largest-remainder method; ties go to the earlier line, so results are
 *   deterministic and the shares always sum to the total.
 *
 * Pure domain code: no framework, database or I/O.
 */

/** Largest single amount (10^15 minor units). Lower business limits are configuration. */
export const MONEY_MAX_MINOR = 10n ** 15n;
/** Quantity per cart/order line (same bound as inventory reservations). */
export const MAX_LINE_QUANTITY = 1000;
/** 100% in basis points. */
export const BPS_PER_UNIT = 10_000n;

export function moneyOutOfRange(value: bigint): DomainError {
  return new DomainError('RULE_VIOLATION', 'MONEY_OUT_OF_RANGE', 'The amount is out of range.', [
    { field: 'amountMinor', issue: `${value} is outside 0…${MONEY_MAX_MINOR}` },
  ]);
}

function checkRange(value: bigint): bigint {
  if (value < 0n || value > MONEY_MAX_MINOR) throw moneyOutOfRange(value);
  return value;
}

/** Rounds `numerator / denominator` half-up for non-negative operands. */
export function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('denominator must be positive');
  if (numerator < 0n) throw new RangeError('numerator must not be negative');
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export class Money {
  private constructor(
    readonly minor: bigint,
    readonly currency: string,
    readonly marketId: string,
  ) {}

  /** From minor units (bigint, or a decimal digit string as sent by the API). */
  static of(minor: bigint | string, currency: string, marketId: string): Money {
    let value: bigint;
    if (typeof minor === 'string') {
      if (!/^[0-9]{1,16}$/.test(minor)) {
        throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'The amount is not valid.', [
          { field: 'amountMinor', issue: 'must be a string of 1–16 digits' },
        ]);
      }
      value = BigInt(minor);
    } else {
      value = minor;
    }
    if (!/^[A-Z]{3}$/.test(currency)) throw new RangeError(`invalid currency code ${currency}`);
    if (!marketId) throw new RangeError('marketId is required');
    return new Money(checkRange(value), currency, marketId);
  }

  static zero(currency: string, marketId: string): Money {
    return Money.of(0n, currency, marketId);
  }

  private with(minor: bigint): Money {
    return new Money(checkRange(minor), this.currency, this.marketId);
  }

  private assertCompatible(other: Money): void {
    if (other.currency !== this.currency) {
      throw new DomainError(
        'RULE_VIOLATION',
        'CURRENCY_MISMATCH',
        'Amounts in different currencies cannot be combined.',
        [{ issue: `${this.currency} vs ${other.currency}` }],
      );
    }
    if (other.marketId !== this.marketId) {
      throw new DomainError(
        'RULE_VIOLATION',
        'MARKET_MISMATCH',
        'Amounts from different markets cannot be combined.',
        [{ issue: `${this.marketId} vs ${other.marketId}` }],
      );
    }
  }

  plus(other: Money): Money {
    this.assertCompatible(other);
    return this.with(this.minor + other.minor);
  }

  /** Never goes below zero: a discount larger than the amount is a rule violation. */
  minus(other: Money): Money {
    this.assertCompatible(other);
    const result = this.minor - other.minor;
    if (result < 0n) {
      throw new DomainError('RULE_VIOLATION', 'MONEY_NEGATIVE', 'The result would be negative.', [
        { issue: `${this.minor} − ${other.minor}` },
      ]);
    }
    return this.with(result);
  }

  /** Signed difference for comparisons and reporting (not persisted as an amount). */
  differenceFrom(other: Money): bigint {
    this.assertCompatible(other);
    return this.minor - other.minor;
  }

  times(quantity: number): Money {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
      throw new DomainError('INVALID_INPUT', 'INVALID_QUANTITY', 'The quantity is not valid.', [
        { field: 'quantity', issue: `1–${MAX_LINE_QUANTITY}` },
      ]);
    }
    return this.with(this.minor * BigInt(quantity));
  }

  /** `round_half_up(amount × bps / 10000)` — e.g. 244950 × 1500 bps = 36742.5 → 36743. */
  percentage(bps: number): Money {
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
      throw new DomainError('INVALID_INPUT', 'INVALID_RATE', 'The rate is not valid.', [
        { field: 'bps', issue: '0–10000 basis points' },
      ]);
    }
    return this.with(divideHalfUp(this.minor * BigInt(bps), BPS_PER_UNIT));
  }

  min(other: Money): Money {
    this.assertCompatible(other);
    return this.minor <= other.minor ? this : other;
  }

  isZero(): boolean {
    return this.minor === 0n;
  }

  equals(other: Money): boolean {
    return (
      this.minor === other.minor &&
      this.currency === other.currency &&
      this.marketId === other.marketId
    );
  }

  /** API shape: minor units as a decimal string (plan §9.3). */
  toJSON(): { amountMinor: string; currency: string } {
    return { amountMinor: this.minor.toString(), currency: this.currency };
  }

  /**
   * Splits this amount over `weights` with the largest-remainder method. Each share is
   * floor(total × w / Σw); the leftover units go one by one to the largest fractional remainders,
   * ties to the earlier weight. Σ shares = total, always.
   */
  allocate(weights: readonly bigint[]): Money[] {
    if (weights.length === 0) throw new RangeError('allocate needs at least one weight');
    if (weights.some((w) => w < 0n)) throw new RangeError('weights must not be negative');
    const sum = weights.reduce((a, b) => a + b, 0n);
    if (sum === 0n) throw new RangeError('weights must not all be zero');
    const total = this.minor;
    const shares = weights.map((w) => (total * w) / sum);
    const remainders = weights.map((w, index) => ({ index, remainder: (total * w) % sum }));
    let leftover = total - shares.reduce((a, b) => a + b, 0n);
    remainders.sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
    for (const { index } of remainders) {
      if (leftover === 0n) break;
      shares[index]! += 1n;
      leftover -= 1n;
    }
    return shares.map((s) => this.with(s));
  }

  /**
   * Cash rounding (cash orders only): the final payable rounded half-up once to the market's
   * increment. `adjustmentMinor` is signed (+ the customer pays more, − the platform absorbs it)
   * and is shown as its own line.
   */
  roundForCash(incrementMinor: bigint): { rounded: Money; adjustmentMinor: bigint } {
    if (incrementMinor < 1n) throw new RangeError('cash rounding increment must be ≥ 1');
    const rounded = divideHalfUp(this.minor, incrementMinor) * incrementMinor;
    return { rounded: this.with(rounded), adjustmentMinor: rounded - this.minor };
  }
}

/** Sum of amounts of one currency and market; `zero` gives the currency for an empty list. */
export function sumMoney(amounts: readonly Money[], zero: Money): Money {
  return amounts.reduce((total, amount) => total.plus(amount), zero);
}
