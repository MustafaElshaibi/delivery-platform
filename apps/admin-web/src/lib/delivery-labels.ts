/** Display helpers for the delivery screens (codes come from the API; texts from `t`). */
import type { Messages } from '../i18n/messages.en';

/** Short, readable order reference (same as the merchant board: last 6 characters of the id). */
export const shortRef = (id: string) => `#${id.replace(/-/g, '').slice(-6).toUpperCase()}`;

/** "3 min", "2 h 5 min", "less than a minute" since an ISO time, in the reader's language. */
export function formatAge(t: Messages, iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return t.time.lessThanMinute;
  if (minutes < 60) return t.time.minutes(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return t.time.hours(hours, minutes % 60);
  return t.time.days(Math.floor(hours / 24));
}

/** "350 m", "2.4 km". */
export function formatDistance(t: Messages, metres: number | null): string {
  if (metres === null) return t.time.noLocation;
  return metres < 1000 ? t.time.metres(metres) : t.time.kilometres((metres / 1000).toFixed(1));
}
