import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Review of cash shortages (T-SETTLEMENT-003; D-012, D-017b): a person proposes a resolution with a
 * reason, and a different person (by user id, whatever their roles) approves or rejects it. Only
 * shortages are resolved here; overpayments need the refund flow and stay open. Pure.
 */

export type DiscrepancyStatus = 'OPEN' | 'PROPOSED' | 'RESOLVED';
export type DiscrepancyKind =
  | 'CUSTOMER_COLLECTION_SHORTAGE'
  | 'OVERPAYMENT_KEPT'
  | 'DISPUTED_COLLECTION'
  | 'COURIER_REMITTANCE_SHORTAGE';

export type DiscrepancyCustody = 'PLATFORM' | 'MERCHANT';
export type Resolution = 'COURIER_RESPONSIBLE' | 'WRITE_OFF' | 'NO_LEDGER_EFFECT';

const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);

export const reasonRequired = () =>
  new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'A reason is required.', [
    { field: 'reason', issue: '3–500 characters' },
  ]);

export function cleanReason(reason: string | undefined): string {
  const r = (reason ?? '').trim();
  if (r.length < 3 || r.length > 500) throw reasonRequired();
  return r;
}

/**
 * Cash a merchant courier collected is between the courier and the merchant (D-012): the platform
 * never held it, so its review records a finding and posts nothing. NO_LEDGER_EFFECT is the only
 * resolution there, and it is never one for platform cash.
 */
export function assertResolutionFits(custody: DiscrepancyCustody, resolution: Resolution): void {
  if (custody === 'MERCHANT' && resolution !== 'NO_LEDGER_EFFECT') {
    throw new DomainError(
      'RULE_VIOLATION',
      'CASH_HELD_BY_MERCHANT',
      'The merchant holds this cash: the difference can only be closed without a ledger effect.',
    );
  }
  if (custody === 'PLATFORM' && resolution === 'NO_LEDGER_EFFECT') {
    throw new DomainError(
      'RULE_VIOLATION',
      'RESOLUTION_NOT_ALLOWED',
      'A difference in platform cash must be settled through the books.',
    );
  }
}

/** Whether this discrepancy is a shortage that can be resolved by review (and how much). */
export function resolvableShortage(d: { kind: DiscrepancyKind; differenceMinor: bigint }): bigint {
  if (d.kind === 'OVERPAYMENT_KEPT' || d.differenceMinor >= 0n) {
    throw new DomainError(
      'RULE_VIOLATION',
      'DISCREPANCY_NOT_RESOLVABLE',
      'Only shortages can be resolved here. Overpayments and disputes without a shortage wait for the refund and dispute flows.',
    );
  }
  return -d.differenceMinor;
}

export function assertCanPropose(status: DiscrepancyStatus): void {
  if (status !== 'OPEN') {
    throw conflict(
      'DISCREPANCY_STATE_CONFLICT',
      status === 'PROPOSED'
        ? 'A resolution is already waiting for approval.'
        : 'This difference is already resolved.',
    );
  }
}

/** Four eyes: the approver is never the proposer. */
export function assertCanDecide(
  d: { status: DiscrepancyStatus; proposedBy: string | null },
  deciderId: string,
): void {
  if (d.status !== 'PROPOSED') {
    throw conflict(
      'DISCREPANCY_STATE_CONFLICT',
      d.status === 'OPEN'
        ? 'Nothing is waiting for approval.'
        : 'This difference is already resolved.',
    );
  }
  if (d.proposedBy === deciderId) {
    throw new DomainError(
      'FORBIDDEN',
      'FOUR_EYES_REQUIRED',
      'Someone other than the person who proposed it must approve or reject it.',
    );
  }
}
