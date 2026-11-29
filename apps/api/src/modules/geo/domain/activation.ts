import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Commercial activation of a country or an operating market (D-004, D-017c as decided in session
 * 28): only an account holding `markets.activate` (SUPER_ADMIN) may switch it on or off, and every
 * switch carries a reason for the audit log. Operations keep managing geography (regions, cities,
 * areas) with `geo.manage`. Pure.
 */
export function assertActivationAllowed(input: {
  changing: boolean;
  mayActivate: boolean;
  reason: string | undefined;
}): string | null {
  if (!input.changing) return null;
  if (!input.mayActivate) {
    throw new DomainError(
      'FORBIDDEN',
      'ACTIVATION_NOT_PERMITTED',
      'Only a super administrator can activate or deactivate a country or market.',
    );
  }
  const reason = input.reason?.trim() ?? '';
  if (reason.length < 3) {
    throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Give a reason for this change.', [
      { field: 'reason', issue: 'required (3–500 characters) when activating or deactivating' },
    ]);
  }
  return reason;
}
