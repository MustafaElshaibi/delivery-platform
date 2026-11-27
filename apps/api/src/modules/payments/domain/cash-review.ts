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
