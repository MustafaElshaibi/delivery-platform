import {
  type CountryCode,
  isSupportedCountry,
  parsePhoneNumberWithError,
} from 'libphonenumber-js/max';
import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Normalizes a phone number to E.164 (+967...). A national number is read in `country`, the
 * one the user selected (ISO 3166-1 alpha-2); `defaultRegion` (DEFAULT_PHONE_REGION) only
 * serves clients that send none. A number starting with "+" carries its own country. Uses the
 * full metadata set so mobile/landline validity is checked, not only the length.
 */
export function normalizePhone(input: string, defaultRegion: string, country?: string): string {
  try {
    if (country !== undefined && !isSupportedCountry(country)) throw new Error('country');
    const parsed = parsePhoneNumberWithError(
      input.trim(),
      (country ?? defaultRegion) as CountryCode,
    );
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
