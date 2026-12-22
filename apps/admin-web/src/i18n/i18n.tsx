import { createContext, type ReactNode, useCallback, useContext } from 'react';
import { ar } from './messages.ar';
import { en, type Messages } from './messages.en';
import { useHydrated } from '../lib/use-hydrated';
import { chooseLocale, type Locale } from './locale';

const catalogs: Record<Locale, Messages> = { ar, en };

export const messagesFor = (locale: Locale): Messages => catalogs[locale];

const LocaleContext = createContext<Locale>('ar');

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export const useLocale = (): Locale => useContext(LocaleContext);

/** Every text of the console in the chosen language (T-WEB-010). */
export const useT = (): Messages => messagesFor(useLocale());

export interface ApiFailureLike {
  code: string;
  message: string;
  details?: { field?: string; issue: string }[];
}

/** Codes whose details name what to fix (a polygon's self-crossing, a value out of range). */
const WITH_DETAILS = new Set([
  'INVALID_BOUNDARY',
  'POLICY_VALUE_INVALID',
  'MARKET_NOT_READY',
  'COVERAGE_INVALID',
]);

/**
 * User-facing text for an API error. Codes are stable (plan §11.2); an unknown code shows a
 * generic message with the code in Arabic, and the API's own (English) message in English.
 * For a few codes the API's details are appended: they come from PostGIS or the policy registry
 * and stay in English (support reads them back to engineering).
 */
export function describeError(t: Messages, locale: Locale, error: ApiFailureLike): string {
  const known = (t.errors as Record<string, string>)[error.code];
  const base = known ?? (locale === 'en' ? error.message : t.common.unexpected(error.code));
  return WITH_DETAILS.has(error.code) && error.details?.length
    ? `${base} ${error.details.map((d) => d.issue).join('; ')}`
    : base;
}

/** `describeError` bound to the current language. */
export function useDescribeError(): (error: ApiFailureLike) => string {
  const locale = useLocale();
  return useCallback((error) => describeError(messagesFor(locale), locale, error), [locale]);
}

/**
 * Switches between Arabic and English. Disabled until hydrated: the page arrives server-rendered
 * after each switch, and a click before React attaches the handler would do nothing.
 */
export function LanguageSwitch() {
  const locale = useLocale();
  const t = useT();
  const hydrated = useHydrated();
  const other: Locale = locale === 'ar' ? 'en' : 'ar';
  return (
    <button
      type="button"
      data-testid="language-switch"
      lang={other}
      disabled={!hydrated}
      className="rounded-md px-2 py-1 text-sm text-slate-600 hover:bg-slate-100"
      onClick={() => chooseLocale(other)}
    >
      {t.common.otherLanguage}
    </button>
  );
}
