import { assertCompensable } from './compensation.js';

const resolved = (responsibleParty: string | null) => ({ status: 'RESOLVED', responsibleParty });

describe('assertCompensable', () => {
  it('allows a party the review did not hold responsible', () => {
    expect(() => assertCompensable(resolved('PLATFORM'), 'COURIER')).not.toThrow();
    expect(() => assertCompensable(resolved('CUSTOMER'), 'MERCHANT')).not.toThrow();
    expect(() => assertCompensable(resolved('COURIER'), 'MERCHANT')).not.toThrow();
  });

  it.each([
    [{ status: 'OPEN', responsibleParty: null }, 'INCIDENT_NOT_RESOLVED'],
    [resolved('UNDETERMINED'), 'RESPONSIBILITY_UNDETERMINED'],
    [resolved(null), 'RESPONSIBILITY_UNDETERMINED'],
    [resolved('COURIER'), 'BENEFICIARY_RESPONSIBLE'],
  ])('refuses %o with %s', (incident, code) => {
    expect(() => assertCompensable(incident, 'COURIER')).toThrow(expect.objectContaining({ code }));
  });
});
