import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Merchant couriers (T-DELIVERY-011; D-014, D-022). Framework-free.
 */
export interface BranchScope {
  allBranches: boolean;
  storeIds: readonly string[];
}

/**
 * Whether a member may see or act on something with `target` scope: a member limited to branches
 * never reaches other branches, nor anything that serves all of them.
 */
export function withinMemberScope(member: BranchScope, target: BranchScope): boolean {
  if (member.allBranches) return true;
  return !target.allBranches && target.storeIds.every((id) => member.storeIds.includes(id));
}

/** Exactly one of "all branches" or a non-empty branch list. */
export function assertScopeShape(scope: BranchScope): void {
  if (scope.allBranches === scope.storeIds.length > 0) {
    throw new DomainError(
      'INVALID_INPUT',
      'INVALID_BRANCH_SCOPE',
      'Choose all branches, or at least one branch.',
      [{ field: 'storeIds', issue: 'empty exactly when allBranches is true' }],
    );
  }
}

export type NominationStatusValue = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'REVOKED' | 'EXPIRED';

/** A PENDING nomination past its time counts as expired, whether or not the row says so yet. */
export function effectiveNominationStatus(
  n: { status: NominationStatusValue; expiresAt: Date },
  now: Date,
): NominationStatusValue {
  return n.status === 'PENDING' && n.expiresAt <= now ? 'EXPIRED' : n.status;
}
