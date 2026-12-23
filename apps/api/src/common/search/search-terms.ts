import { DomainError } from '../errors/domain-error.js';

/** Limits of a search text, counted after normalising (T-CATALOG-006). Framework-free. */
export const SEARCH_MIN_CHARS = 2;
export const SEARCH_MAX_CHARS = 60;
export const SEARCH_MAX_WORDS = 6;

export interface SearchTerms {
  /** The whole normalised text: what a name is asked to start with. */
  text: string;
  words: string[];
}

const invalid = (issue: string) =>
  new DomainError('INVALID_INPUT', 'SEARCH_QUERY_INVALID', 'The search text is not valid.', [
    { field: 'q', issue },
  ]);

/** `normalized` is the answer of the database's `search_normalize`. */
export function searchTerms(normalized: string): SearchTerms {
  const length = [...normalized].length;
  if (length < SEARCH_MIN_CHARS) throw invalid(`at least ${SEARCH_MIN_CHARS} characters`);
  if (length > SEARCH_MAX_CHARS) throw invalid(`at most ${SEARCH_MAX_CHARS} characters`);
  const words = normalized.split(' ');
  if (words.length > SEARCH_MAX_WORDS) throw invalid(`at most ${SEARCH_MAX_WORDS} words`);
  return { text: normalized, words: [...new Set(words)] };
}

/** `%`, `_` and backslash are plain characters in a LIKE pattern built from this. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}
