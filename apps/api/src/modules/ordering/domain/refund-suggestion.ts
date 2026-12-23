import { type FundedBy, splitByLargestRemainder } from '../../promotions/discount.public.js';

export interface DiscountedLine {
  orderItemId: string;
  quantity: number;
  lineTotalMinor: bigint;
  discountShareMinor: bigint;
}

/**
 * What a full refund of each line of a discounted order would look like (ADR-0048, P9): what the
 * customer paid for it, and who bears that, from the stored share. A proposal only: staff state
 * the allocation themselves (D-032). Delivery fees are not part of a line.
 */
export function refundSuggestions(input: {
  lines: readonly DiscountedLine[];
  commissionMinor: bigint;
  fundedBy: FundedBy;
}) {
  const lines = input.lines.filter((line) => line.quantity > 0);
  const byStore = input.fundedBy === 'MERCHANT';
  // Each line's part of the commission follows its commission base.
  const bases = lines.map((line) => line.lineTotalMinor - (byStore ? line.discountShareMinor : 0n));
  const commission = splitByLargestRemainder(input.commissionMinor, bases);
  return lines.map((line, i) => {
    const platform = byStore ? 0n : line.discountShareMinor;
    return {
      orderItemId: line.orderItemId,
      quantity: line.quantity,
      refundMinor: bases[i]! - platform,
      allocation: {
        merchantPayableReversalMinor: bases[i]! - commission[i]!,
        commissionReversalMinor: commission[i]!,
        deliveryFeeReversalMinor: 0n,
        platformDiscountReversalMinor: platform,
        platformAbsorbedMinor: 0n,
      },
    };
  });
}
