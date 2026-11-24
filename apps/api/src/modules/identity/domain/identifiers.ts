import { type CountryCode, parsePhoneNumberWithError } from 'libphonenumber-js/max';
import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Normalizes a phone number to E.164 (+967...). National numbers are interpreted in the default
 * region (DEFAULT_PHONE_REGION, YE). Uses the full metadata set so mobile/landline validity is
 * checked, not only the length.
 */
export function normalizePhone(input: string, defaultRegion: string): string {
  try {
    const parsed = parsePhoneNumberWithError(input.trim(), defaultRegion as CountryCode);
    if (!parsed.isValid()) {
      throw new Error('invalid');
    }
    return parsed.number;
  } catch {
    throw new DomainError('INVALID_INPUT', 'INVALID_PHONE', 'The phone number is not valid.', [
      { field: 'phone', issue: 'must be a valid phone number' },
    ]);
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lower-cases and trims an email address. Matches the DB CHECK constraint. */
export function normalizeEmail(input: string): string {
  const email = input.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new DomainError('INVALID_INPUT', 'INVALID_EMAIL', 'The email address is not valid.', [
      { field: 'email', issue: 'must be a valid email address' },
    ]);
  }
  return email;
}

/** Shows only the last digits of a phone number (for UI/audit metadata). */
export function maskPhone(phone: string): string {
  return phone.length <= 4 ? '****' : `${'*'.repeat(phone.length - 4)}${phone.slice(-4)}`;
}

export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}
