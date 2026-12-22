/**
 * Display and entry helpers for the merchant's own couriers (T-DELIVERY-011). No business rules:
 * the API decides who may be nominated, approved or ended.
 */
import { toAsciiDigits } from './digits';

/** E.164: "+", the country code, at most 15 digits in all. */
export const E164 = /^\+[1-9][0-9]{7,14}$/;

/**
 * What a person typed → the E.164 number, or null. Spaces, dashes and brackets are dropped,
 * Arabic-Indic digits and a leading "00" are accepted. A national number is refused: the form
 * asks for the country code, so nothing is guessed.
 */
export function parsePhone(input: string): string | null {
  const text = toAsciiDigits(input)
    .replace(/[\s\-().\u200e\u200f]/g, '')
    .replace(/^00/, '+');
  return E164.test(text) ? text : null;
}

export type CourierState = 'APPLIED' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'ENDED';

/** An ended employment reads as ended, whatever status the profile was left with. */
export function courierState(courier: {
  status: string;
  employmentEndedAt?: unknown;
}): CourierState {
  return courier.employmentEndedAt ? 'ENDED' : (courier.status as CourierState);
}

/** There is an employment to end: not ended already, and the application was not rejected. */
export function canEnd(courier: { status: string; employmentEndedAt?: unknown }): boolean {
  const state = courierState(courier);
  return state !== 'ENDED' && state !== 'REJECTED';
}

export const stateTone = (state: CourierState): 'green' | 'amber' | 'slate' | 'red' =>
  state === 'APPROVED'
    ? 'green'
    : state === 'APPLIED'
      ? 'amber'
      : state === 'ENDED'
        ? 'slate'
        : 'red';

/** The branches served, by name, or the "all branches" text. */
export function branchList(
  scope: { allBranches: boolean; storeIds: readonly string[] },
  stores: readonly { id: string; name: string }[],
  texts: { allBranches: string; otherBranch: string },
): string {
  if (scope.allBranches) return texts.allBranches;
  const names = new Map(stores.map((s) => [s.id, s.name]));
  return scope.storeIds.map((id) => names.get(id) ?? texts.otherBranch).join('، ');
}
