import { DomainError } from '../../../common/errors/domain-error.js';
import { computeQuote, type QuoteInput, type QuoteComponents } from '../../pricing/quote.public.js';
import { type FundedBy, keptShare } from '../../promotions/discount.public.js';

export interface RevisionLine {
  orderItemId: string;
  quantity: number;
  lineTotalMinor: string;
  discountShareMinor: string;
}

export function revisionLines(value: unknown): RevisionLine[] {
  if (!Array.isArray(value)) throw new Error('Invalid persisted order revision lines');
  return value.map((v: unknown) => {
    if (
      typeof v !== 'object' ||
      v === null ||
      !('orderItemId' in v) ||
      !('quantity' in v) ||
      !('lineTotalMinor' in v) ||
      typeof v.orderItemId !== 'string' ||
      typeof v.quantity !== 'number' ||
      typeof v.lineTotalMinor !== 'string'
    ) {
      throw new Error('Invalid persisted order revision line');
    }
    // Revisions written before ADR-0048 have no share.
    const share = 'discountShareMinor' in v ? v.discountShareMinor : '0';
    if (typeof share !== 'string') throw new Error('Invalid persisted order revision line');
    return {
      orderItemId: v.orderItemId,
      quantity: v.quantity,
      lineTotalMinor: v.lineTotalMinor,
      discountShareMinor: share,
    };
  });
}

export interface UnavailableLine {
  orderItemId: string;
  unavailableQuantity: number;
}

export interface SnapshotLine {
  id: string;
  quantity: number;
  unitPriceMinor: bigint;
  optionPricesMinor: readonly bigint[];
  /** The line's share of the order's discount when it was placed. */
  discountShareMinor?: bigint;
}

/**
 * Re-price the effective quantities through checkout's pure pricing formula (D-015). A discount
 * follows the lines: each keeps ceil(share × kept ÷ ordered); its conditions are not checked
 * again, because the customer did not cause the change (ADR-0048).
 */
export function computeOrderRevision(
  snapshot: readonly SnapshotLine[],
  effectiveQuantities: ReadonlyMap<string, number>,
  unavailable: readonly UnavailableLine[],
  pricing: Omit<QuoteInput, 'lines' | 'discount'>,
  confirmedPayableMinor: bigint,
  fundedBy: FundedBy | null = null,
): { quantities: Map<string, number>; components: QuoteComponents | null; minimumFailed: boolean } {
  if (unavailable.length === 0) {
    throw new DomainError(
      'INVALID_INPUT',
      'UNAVAILABLE_ITEMS_EMPTY',
      'Select an unavailable item.',
    );
  }
  const quantities = new Map(effectiveQuantities);
  const byId = new Map(snapshot.map((line) => [line.id, line]));
  const seen = new Set<string>();
  for (const item of unavailable) {
    const line = byId.get(item.orderItemId);
    const quantity = quantities.get(item.orderItemId);
    if (
      !line ||
      quantity === undefined ||
      seen.has(item.orderItemId) ||
      !Number.isInteger(item.unavailableQuantity) ||
      item.unavailableQuantity < 1 ||
      item.unavailableQuantity > quantity
    ) {
      throw new DomainError(
        'INVALID_INPUT',
        'UNAVAILABLE_QUANTITY_INVALID',
        'Unavailable quantities must match remaining order items.',
      );
    }
    seen.add(item.orderItemId);
    quantities.set(item.orderItemId, quantity - item.unavailableQuantity);
  }
  const kept = snapshot.filter((line) => (quantities.get(line.id) ?? 0) > 0);
  const lines = kept.map((line) => ({
    unitPriceMinor: line.unitPriceMinor,
    optionPricesMinor: line.optionPricesMinor,
    quantity: quantities.get(line.id)!,
  }));
  if (lines.length === 0) return { quantities, components: null, minimumFailed: false };
  const price = (rounding: 'up' | 'down') =>
    computeQuote({
      ...pricing,
      lines,
      discount: fundedBy && {
        fundedBy,
        shares: kept.map((line) =>
          keptShare(
            line.discountShareMinor ?? 0n,
            quantities.get(line.id)!,
            line.quantity,
            rounding,
          ),
        ),
      },
    });
  let components: QuoteComponents;
  try {
    components = price('up');
    // A discount never makes the payable amount zero (ADR-0048): round the shares down instead,
    // and if nothing is left to pay even then, end the order like one with nothing left.
    if (fundedBy && components.payable.minor === 0n) components = price('down');
  } catch (error) {
    if (error instanceof DomainError && error.code === 'MINIMUM_ORDER_NOT_MET') {
      return { quantities, components: null, minimumFailed: true };
    }
    throw error;
  }
  if (fundedBy && components.payable.minor === 0n) {
    return { quantities, components: null, minimumFailed: false };
  }
  if (components.payable.minor > confirmedPayableMinor) {
    throw new DomainError(
      'CONFLICT',
      'REVISION_TOTAL_INCREASE',
      'The revised total exceeds the confirmed total.',
    );
  }
  return { quantities, components, minimumFailed: false };
}
