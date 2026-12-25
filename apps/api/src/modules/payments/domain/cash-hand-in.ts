import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Courier hand-ins order by order (T-SETTLEMENT-009; D-012). Pure: which payments a hand-in or a
 * declared shortage covers, and how much of each.
 */

/** Most orders one hand-in names. */
export const MAX_ORDERS_PER_HAND_IN = 200;

/** A collected cash payment with something not covered yet. */
export interface OpenCollection {
  paymentId: string;
  openMinor: bigint;
}

export interface Allocation {
  paymentId: string;
  amountMinor: bigint;
}

/** The receipt number as people read it: CR-000123. */
export const receiptNumberText = (n: bigint): string => `CR-${n.toString().padStart(6, '0')}`;

/**
 * The allocations of a hand-in of chosen orders (given oldest first). The amount is the sum of
 * what is open on them. Only when Finance says so, it may be less by part of the newest one: that
 * order stays partly open.
 */
export function planHandIn(
  chosen: readonly OpenCollection[],
  amountMinor: bigint,
  allowPartlyCoveredOrder: boolean,
): Allocation[] {
  const sum = chosen.reduce((s, c) => s + c.openMinor, 0n);
  const newest = chosen[chosen.length - 1]?.openMinor ?? 0n;
  const partly = allowPartlyCoveredOrder && amountMinor < sum && amountMinor > sum - newest;
  if (amountMinor !== sum && !partly) {
    throw new DomainError(
      'RULE_VIOLATION',
      'HANDOVER_AMOUNT_MISMATCH',
      'The amount is not what is still open on the chosen orders.',
      [{ field: 'amountMinor', issue: `open on the chosen orders ${sum}` }],
    );
  }
  return allocate(chosen, amountMinor).covered;
}

/** Lays an amount over collections in the given order; what it does not reach is the rest. */
export function allocate(
  collections: readonly OpenCollection[],
  amountMinor: bigint,
): { covered: Allocation[]; rest: Allocation[] } {
  let left = amountMinor;
  const covered: Allocation[] = [];
  const rest: Allocation[] = [];
  for (const c of collections) {
    const take = left < c.openMinor ? left : c.openMinor;
    if (take > 0n) covered.push({ paymentId: c.paymentId, amountMinor: take });
    if (c.openMinor > take) {
      rest.push({ paymentId: c.paymentId, amountMinor: c.openMinor - take });
    }
    left -= take;
  }
  return { covered, rest };
}
