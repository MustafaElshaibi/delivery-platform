import { DomainError } from '../../../common/errors/domain-error.js';
import { Money, sumMoney } from './money.js';

/**
 * The quote formula (docs/pricing-and-inventory.md "Price components and the quote"; D-011,
 * D-003a). The server computes every component; clients never send totals. Pure domain code.
 *
 *   itemsSubtotal     = Σ (unit price + Σ option prices) × quantity
 *   (one discount: a store offer is merchantDiscounts, a platform code platformDiscounts)
 *   commissionBase    = itemsSubtotal − merchantDiscounts
 *   commission        = PERCENTAGE(bps) | FIXED, capped at commissionBase
 *   exactPayable      = itemsSubtotal − merchantDiscounts − platformDiscounts
 *                       + deliveryFee + serviceFee + tax
 *   cashRounding      = cash only, half-up once to the market increment
 *   payable           = exactPayable + cashRounding
 *
 * The caller chooses the discount and its shares per line (ADR-0048, promotions module). The
 * service fee is disabled (D-011) and no tax is configured (no invented rates).
 */

export interface QuoteLineInput {
  unitPriceMinor: bigint;
  optionPricesMinor: readonly bigint[];
  quantity: number;
}

export interface CommissionInput {
  strategy: 'PERCENTAGE' | 'FIXED';
  rateBps: number | null;
  fixedMinor: bigint | null;
}

export interface QuoteInput {
  currency: string;
  marketId: string;
  lines: readonly QuoteLineInput[];
  deliveryFeeMinor: bigint;
  commission: CommissionInput;
  paymentMethod: 'CASH' | 'ONLINE';
  cashRoundingMinor: bigint;
  minimumOrderMinor: bigint | null;
  /** The chosen discount, one share per line; absent without a discount. */
  discount?: DiscountInput | null;
}

export interface DiscountInput {
  fundedBy: 'MERCHANT' | 'PLATFORM';
  shares: readonly bigint[];
}

export interface QuoteComponents {
  lineTotals: Money[];
  itemsSubtotal: Money;
  merchantDiscounts: Money;
  platformDiscounts: Money;
  /** The discount of each line, in the order given (0 without one). */
  lineDiscounts: bigint[];
  commissionBase: Money;
  commission: Money;
  deliveryFee: Money;
  serviceFee: Money;
  tax: Money;
  exactPayable: Money;
  /** Signed: + the customer pays more, − the platform absorbs (cash only; 0 online). */
  cashRoundingMinor: bigint;
  payable: Money;
}

export function computeQuote(input: QuoteInput): QuoteComponents {
  const money = (minor: bigint) => Money.of(minor, input.currency, input.marketId);
  const zero = money(0n);
  if (input.lines.length === 0) {
    throw new DomainError('RULE_VIOLATION', 'CART_EMPTY', 'The cart is empty.');
  }
  const lineTotals = input.lines.map((line) =>
    sumMoney(line.optionPricesMinor.map(money), money(line.unitPriceMinor)).times(line.quantity),
  );
  const itemsSubtotal = sumMoney(lineTotals, zero);
  if (input.minimumOrderMinor !== null && itemsSubtotal.minor < input.minimumOrderMinor) {
    throw new DomainError(
      'RULE_VIOLATION',
      'MINIMUM_ORDER_NOT_MET',
      'The order is below the minimum for this store.',
      [{ field: 'itemsSubtotal', issue: `minimum ${input.minimumOrderMinor}` }],
    );
  }
  // The minimum above looks at the items before any discount.
  const lineDiscounts = input.discount ? [...input.discount.shares] : input.lines.map(() => 0n);
  if (
    lineDiscounts.length !== lineTotals.length ||
    lineDiscounts.some((share, i) => share < 0n || share > lineTotals[i]!.minor)
  ) {
    throw new DomainError('RULE_VIOLATION', 'DISCOUNT_INVALID', 'The discount is not valid.');
  }
  const discount = sumMoney(lineDiscounts.map(money), zero);
  const merchantDiscounts = input.discount?.fundedBy === 'MERCHANT' ? discount : zero;
  const platformDiscounts = input.discount?.fundedBy === 'PLATFORM' ? discount : zero;
  const commissionBase = itemsSubtotal.minus(merchantDiscounts);
  const commission =
    input.commission.strategy === 'PERCENTAGE'
      ? commissionBase.percentage(input.commission.rateBps ?? 0)
      : money(input.commission.fixedMinor ?? 0n).min(commissionBase);
  const deliveryFee = money(input.deliveryFeeMinor);
  const serviceFee = zero;
  const tax = zero;
  const exactPayable = itemsSubtotal
    .minus(merchantDiscounts)
    .minus(platformDiscounts)
    .plus(deliveryFee)
    .plus(serviceFee)
    .plus(tax);
  const rounded =
    input.paymentMethod === 'CASH'
      ? exactPayable.roundForCash(input.cashRoundingMinor)
      : { rounded: exactPayable, adjustmentMinor: 0n };
  return {
    lineTotals,
    itemsSubtotal,
    merchantDiscounts,
    platformDiscounts,
    lineDiscounts,
    commissionBase,
    commission,
    deliveryFee,
    serviceFee,
    tax,
    exactPayable,
    cashRoundingMinor: rounded.adjustmentMinor,
    payable: rounded.rounded,
  };
}
