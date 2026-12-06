import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Manual compensation (T-DELIVERY-014; D-007, D-009). Framework-free. No amount is ever
 * suggested (no rates are approved): a proposal needs a reviewed incident, and the party the
 * review holds responsible is not compensated.
 */
export type CompensationBeneficiaryValue = 'COURIER' | 'MERCHANT';

export function assertCompensable(
  incident: { status: string; responsibleParty: string | null },
  beneficiary: CompensationBeneficiaryValue,
): void {
  if (incident.status !== 'RESOLVED') {
    throw new DomainError('CONFLICT', 'INCIDENT_NOT_RESOLVED', 'Resolve the incident first.');
  }
  if (!incident.responsibleParty || incident.responsibleParty === 'UNDETERMINED') {
    throw new DomainError(
      'RULE_VIOLATION',
      'RESPONSIBILITY_UNDETERMINED',
      'Compensation needs a reviewed responsible party.',
    );
  }
  if (incident.responsibleParty === beneficiary) {
    throw new DomainError(
      'RULE_VIOLATION',
      'BENEFICIARY_RESPONSIBLE',
      'The responsible party cannot be compensated.',
    );
  }
}
