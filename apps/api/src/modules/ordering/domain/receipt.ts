/** The reference people use for an order everywhere in the product: the end of its id. */
export const orderNumber = (orderId: string): string =>
  `#${orderId.replaceAll('-', '').slice(-6).toUpperCase()}`;

/** "2027-02-07 14:05" in the given IANA time zone, with Latin digits (both languages use it). */
export function localDateTime(at: Date, timeZone: string): string {
  const parts = new Map(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}
