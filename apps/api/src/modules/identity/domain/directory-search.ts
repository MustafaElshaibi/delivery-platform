import { DomainError } from '../../../common/errors/domain-error.js';

/** What a staff directory search looks at: the end of a phone number, an email, or a name. */
export type DirectorySearch =
  | { kind: 'phoneSuffix'; value: string }
  | { kind: 'email'; value: string }
  | { kind: 'text'; value: string };

const invalid = (issue: string) =>
  new DomainError('INVALID_INPUT', 'INVALID_SEARCH', 'This search is too short.', [
    { field: 'q', issue },
  ]);

/** Arabic-Indic and Eastern Arabic-Indic digits as ASCII. */
const asciiDigits = (value: string) =>
  value.replace(/[٠-٩۰-۹]/g, (d) =>
    String(d.charCodeAt(0) - (d.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)),
  );

export function parseDirectorySearch(input: string | undefined): DirectorySearch | null {
  const q = input?.trim();
  if (!q) return null;
  const digits = asciiDigits(q);
  if (/^[+\d\s()-]+$/.test(digits)) {
    const value = digits.replace(/\D/g, '');
    if (value.length < 4) throw invalid('at least the last 4 digits of the phone number');
    return { kind: 'phoneSuffix', value };
  }
  if (q.length < 2) throw invalid('at least 2 characters');
  return q.includes('@') ? { kind: 'email', value: q.toLowerCase() } : { kind: 'text', value: q };
}

/** LIKE wildcards typed by the user are ordinary characters. */
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');
