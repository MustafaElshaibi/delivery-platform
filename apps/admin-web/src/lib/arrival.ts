import type { components } from '@dp/api-client';

export type OrderArrival = components['schemas']['OrderArrivalDto'];

/** "18:40", on the clock of that zone; without one, on the reader's. */
const clock = (iso: string, timeZone: string | undefined, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));

/** What the customer was told about the arrival (D-175). The server decides when it is late. */
export function arrivalText(
  words: {
    waiting: (range: string) => string;
    between: (range: string) => string;
    late: (time: string) => string;
  },
  arrival: OrderArrival,
  timeZone: string | undefined,
  locale: string,
): string {
  // Isolated, so that both ends keep their order in Arabic.
  const range = (from: string | number, to: string | number) => `\u2066${from}–${to}\u2069`;
  if (!arrival.earliest || !arrival.latest) {
    return words.waiting(range(arrival.fromMinutes, arrival.toMinutes));
  }
  const latest = clock(arrival.latest, timeZone, locale);
  return arrival.isLate
    ? words.late(latest)
    : words.between(range(clock(arrival.earliest, timeZone, locale), latest));
}
