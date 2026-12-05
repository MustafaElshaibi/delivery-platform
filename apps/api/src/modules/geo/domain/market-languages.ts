import { DomainError } from '../../../common/errors/domain-error.js';

/** The languages the apps have texts for. A new one needs translations before it is listed. */
export const APP_LANGUAGES = ['ar', 'en'] as const;
export type AppLanguage = (typeof APP_LANGUAGES)[number];

export function assertMarketLanguages(languages: readonly string[], defaultLanguage: string): void {
  if (!languages.includes(defaultLanguage)) {
    throw new DomainError(
      'RULE_VIOLATION',
      'DEFAULT_LANGUAGE_NOT_OFFERED',
      'The default language must be one of the offered languages.',
      [{ field: 'defaultLanguage', issue: 'not offered' }],
    );
  }
}
