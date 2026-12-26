/**
 * Orders for a later time on screen (T-ORDER-011). Times are the store city's, taken from the
 * fields the API gives: the window's own local date and times, and instants formatted in the
 * window's time zone. The device's time zone and clock are never used.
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
  // The left-to-right isolate keeps "13:00–14:00" in this order inside Arabic text.
  const ltr = (s: string) => `\u2066${s}\u2069`;
  const [from, to] = [window.localStart, window.localEnd];
  const range = words.window(localDay(window.localDate, locale), from, to);
  return range.replace(`${from}–${to}`, ltr(`${from}–${to}`));
}

/** An instant of a later order (start by, cancellation deadline) on the store's clock. */
export function onStoreClock(iso: string | Date, window: DeliveryWindow, locale: string): string {
  return formatInZone(String(iso), window.timeZone, locale);
}

interface Timed {
  status: string;
  deliveryWindow: DeliveryWindow | null;
  cancellationDeadline: string | null;
}

/** D-109: nothing is prepared while the customer can still cancel. An order for now: always. */
export function mayStart(order: Pick<Timed, 'cancellationDeadline'>, nowMs: number): boolean {
  return !order.cancellationDeadline || Date.parse(order.cancellationDeadline) <= nowMs;
}

/** An accepted later order that cannot be started yet waits in "Upcoming", off the columns. */
export function isUpcoming(order: Timed, nowMs: number): boolean {
  return order.status === 'ACCEPTED' && order.deliveryWindow !== null && !mayStart(order, nowMs);
}

/** The earliest window first. */
export function byWindow<T extends Timed>(a: T, b: T): number {
  return (
    Date.parse(String(a.deliveryWindow?.startsAt)) - Date.parse(String(b.deliveryWindow?.startsAt))
  );
}

/** "4:05", or "10:40:00" for the long answer times of a later order. */
export function timeLeft(seconds: number): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(seconds % 60)}`
    : `${minutes}:${two(seconds % 60)}`;
}
