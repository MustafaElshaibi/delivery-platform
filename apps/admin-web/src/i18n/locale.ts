import { createIsomorphicFn } from '@tanstack/react-start';
import { getCookie } from '@tanstack/react-start/server';

/** Arabic is the default language of the portal (NFR-13); English is the second. */
export type Locale = 'ar' | 'en';

export const DEFAULT_LOCALE: Locale = 'ar';
export const LOCALE_COOKIE = 'dp_lang';
/** Its name over HTTPS: Secure and bound to this origin (ASVS 3.3.1). */
export const SECURE_LOCALE_COOKIE = `__Host-${LOCALE_COOKIE}`;

export const parseLocale = (value: string | null | undefined): Locale =>
  value === 'en' ? 'en' : DEFAULT_LOCALE;

/** The value of one cookie in a `document.cookie` string. */
export function cookieValue(cookies: string, name: string): string | null {
  for (const part of cookies.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

/**
 * The chosen language: a plain preference cookie (not a secret), read on the server for the first
 * render and in the browser afterwards, so the page never flips language after hydration.
 */
export const currentLocale = createIsomorphicFn()
  .server((): Locale => parseLocale(getCookie(SECURE_LOCALE_COOKIE) ?? getCookie(LOCALE_COOKIE)))
  .client((): Locale =>
    parseLocale(
      cookieValue(document.cookie, SECURE_LOCALE_COOKIE) ??
        cookieValue(document.cookie, LOCALE_COOKIE),
    ),
  );

/** The preference cookie as written in the browser; `secure` when the page came over HTTPS. */
export const localeCookie = (locale: Locale, secure: boolean): string =>
  `${secure ? SECURE_LOCALE_COOKIE : LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;

/** Remembers the language for a year and reloads, so every screen and its data follow it. */
export function chooseLocale(locale: Locale): void {
  document.cookie = localeCookie(locale, window.location.protocol === 'https:');
  window.location.reload();
}

/**
 * The Intl locale for dates and weekdays. Arabic keeps ASCII digits (`nu-latn`), like the rest of
 * the platform, so times and amounts read the same on screens, receipts and the phone apps.
 */
export const intlLocale = (locale: Locale): string => (locale === 'ar' ? 'ar-u-nu-latn' : 'en-GB');

export const directionOf = (locale: Locale): 'rtl' | 'ltr' => (locale === 'ar' ? 'rtl' : 'ltr');
