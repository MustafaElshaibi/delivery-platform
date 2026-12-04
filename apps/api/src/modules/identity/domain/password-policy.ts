import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { DomainError } from '../../../common/errors/domain-error.js';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Small list of very common passwords; a breached-password service can replace this later. */
const COMMON_PASSWORDS = new Set([
  '1234567890',
  '0123456789',
  'password123',
  'password1234',
  'qwertyuiop',
  '1111111111',
  'aaaaaaaaaa',
  '123456789a',
  'iloveyou123',
  'admin12345',
]);

/**
 * NIST SP 800-63B style: length over composition rules, block common passwords and passwords
 * that contain the user's own identifier.
 */
export function assertAcceptablePassword(password: string, identifiers: string[] = []): void {
  const issues: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) {
    issues.push(`must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    issues.push(`must be at most ${PASSWORD_MAX_LENGTH} characters`);
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(password)) {
    issues.push('is too common');
  }
  const fragments = identifiers.flatMap((identifier) => {
    const core = identifier.toLowerCase().replace(/^\+/, '').split('@')[0] ?? '';
    // Phones: also the national part people actually type; its length differs per country.
    const national = parsePhoneNumberFromString(identifier)?.nationalNumber;
    return national ? [core, national] : [core];
  });
  if (fragments.some((f) => f.length >= 6 && lower.includes(f))) {
    issues.push('must not contain your phone number or email');
  }
  if (issues.length > 0) {
    throw new DomainError(
      'INVALID_INPUT',
      'WEAK_PASSWORD',
      'The password does not meet the policy.',
      issues.map((issue) => ({ field: 'password', issue })),
    );
  }
}
