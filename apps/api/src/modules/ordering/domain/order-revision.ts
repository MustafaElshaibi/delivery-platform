import { DomainError } from '../../../common/errors/domain-error.js';
import { computeQuote, type QuoteInput, type QuoteComponents } from '../../pricing/quote.public.js';

export interface RevisionLine {
  orderItemId: string;
  quantity: number;
  lineTotalMinor: string;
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
    return { orderItemId: v.orderItemId, quantity: v.quantity, lineTotalMinor: v.lineTotalMinor };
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
}

/** Re-price the effective quantities through checkout's pure pricing formula (D-015). */
export function computeOrderRevision(
  snapshot: readonly SnapshotLine[],
  effectiveQuantities: ReadonlyMap<string, number>,
  unavailable: readonly UnavailableLine[],
  pricing: Omit<QuoteInput, 'lines'>,
  confirmedPayableMinor: bigint,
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
  const lines = snapshot.flatMap((line) => {
    const quantity = quantities.get(line.id) ?? 0;
    return quantity > 0
      ? [
          {
            unitPriceMinor: line.unitPriceMinor,
            optionPricesMinor: line.optionPricesMinor,
            quantity,
          },
        ]
      : [];
  });
  if (lines.length === 0) return { quantities, components: null, minimumFailed: false };
  let components: QuoteComponents;
  try {
    components = computeQuote({ ...pricing, lines });
  } catch (error) {
    if (error instanceof DomainError && error.code === 'MINIMUM_ORDER_NOT_MET') {
      return { quantities, components: null, minimumFailed: true };
    }
    throw error;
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
