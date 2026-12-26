/**
 * Orders for a later time on screen (T-ORDER-011). Times are the store city's, taken from the
 * fields the API gives: the window's own local date and times, and instants formatted in the
 * window's time zone. The device's time zone is never used.
 */
import type { components } from '@dp/api-client';
import { formatInZone } from './zoned-time';

export type DeliveryWindow = components['schemas']['DeliveryWindowDto'];

/** "Thu 26 Dec" of a calendar date written as YYYY-MM-DD, in the reader's language. */
export function localDay(localDate: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${localDate}T00:00:00Z`));
}

/** The day, date and window of an order, for example "Thu 26 Dec, 13:00–14:00". */
export function windowText(
  words: { window: (day: string, from: string, to: string) => string },
  window: DeliveryWindow,
  locale: string,
): string {
  const [from, to] = [window.localStart, window.localEnd];
  const text = words.window(localDay(window.localDate, locale), from, to);
  // The left-to-right isolate keeps "13:00–14:00" in this order inside Arabic text.
  return text.replace(`${from}–${to}`, `\u2066${from}–${to}\u2069`);
}

/** An instant of a later order (start by, cancellation deadline) on the store's clock. */
export function onStoreClock(iso: string | Date, window: DeliveryWindow, locale: string): string {
  return formatInZone(String(iso), window.timeZone, locale);
}
