import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { DomainError } from '../../../common/errors/domain-error.js';
import { COMMON_PASSWORD_LIST } from './common-passwords.js';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * The bundled list (common-passwords.ts, with its source and licence), built once. Compared in
 * lower case; no outside service is asked.
 */
const COMMON_PASSWORDS: ReadonlySet<string> = new Set(COMMON_PASSWORD_LIST);

/** Shorter words say too little about a person or the platform to refuse on. */
const CONTEXT_WORD_MIN_LENGTH = 4;

/** Lower case without combining marks, so "وصّل" and "وصل" compare equal. */
const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export interface PasswordContext {
  /** The account's display name; each part of it is refused. */
  personName?: string;
  /** The platform's name, as the branding gives it. */
  platformNames?: string[];
}

/** The words of the context that a password must not contain. */
function contextWords(identifiers: string[], context: PasswordContext): string[] {
  const own = identifiers.flatMap((identifier) => {
    const core = identifier.replace(/^\+/, '').split('@')[0] ?? '';
    // Phones: also the national part people actually type; its length differs per country.
    const national = parsePhoneNumberFromString(identifier)?.nationalNumber;
    return national ? [core, national] : [core];
  });
  const names = (context.personName ?? '').split(/[^\p{L}\p{M}\p{N}]+/u);
  const platform = (context.platformNames ?? []).flatMap((n) => [n, n.replace(/\s+/g, '')]);
  // The length is that of the word as written; marks are dropped only to compare.
  return [...own, ...names, ...platform]
    .filter((word) => word.length >= CONTEXT_WORD_MIN_LENGTH)
    .map(plain);
}

/**
 * NIST SP 800-63B style: length over composition rules, block common passwords and passwords
 * that contain the user's phone, email or name, or the platform's name (ASVS 6.2.11). Checked
 * when a password is set; existing passwords stay valid.
 */
export function assertAcceptablePassword(
  password: string,
  identifiers: string[] = [],
  context: PasswordContext = {},
): void {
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
  const compared = plain(password);
  if (contextWords(identifiers, context).some((word) => compared.includes(word))) {
    issues.push('must not contain your name, phone number, email or the platform name');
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
