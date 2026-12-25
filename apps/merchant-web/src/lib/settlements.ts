/**
 * Statement display helpers (T-WEB-005). Money stays a decimal minor-unit string and is formatted
 * with string and BigInt arithmetic only. A signed amount shows its sign in words, never as a
 * bare minus the merchant could misread.
 */
import { formatMinor } from './money';

/** "1,500.50 YER" for a non-negative or negative minor-unit string. */
export function signedMoney(minor: string, exponent: number, currency: string): string {
  const negative = minor.startsWith('-');
  return `${negative ? '-' : ''}${formatMinor(negative ? minor.slice(1) : minor, exponent)} ${currency}`;
}

export type Position = { kind: 'platformOwes' | 'merchantOwes' | 'even'; absolute: string };

/** Who owes whom, from the signed net of a statement (positive: the platform owes the party). */
export function position(netMinor: string): Position {
  if (/^-?0+$/.test(netMinor)) return { kind: 'even', absolute: '0' };
  return netMinor.startsWith('-')
    ? { kind: 'merchantOwes', absolute: netMinor.slice(1) }
    : { kind: 'platformOwes', absolute: netMinor };
}

/** Still to be paid to the merchant: payable − paid (never negative). */
export function stillPayable(payableMinor: string, paidMinor: string): string {
  const left = BigInt(payableMinor) - BigInt(paidMinor);
  return (left > 0n ? left : 0n).toString();
}

/**
 * What the statement still owes the merchant, or null for a carried-forward statement: its
 * balance reappears as "brought forward" on the newer statement, so showing it here would count
 * it twice.
 */
export function stillPayableFor(
  status: string,
  payableMinor: string,
  paidMinor: string,
): string | null {
  return status === 'CARRIED_FORWARD' ? null : stillPayable(payableMinor, paidMinor);
}

/** How a payout reads to a merchant: unknown outcomes are "being confirmed", never failed. */
export function payoutWording(
  status: string,
): 'beingConfirmed' | 'paid' | 'failed' | 'returned' | 'sent' {
  switch (status) {
    case 'SUCCEEDED':
      return 'paid';
    case 'FAILED':
      return 'failed';
    case 'RETURNED':
      return 'returned';
    case 'UNKNOWN':
      return 'beingConfirmed';
    default:
      return 'sent';
  }
}

/**
 * "14 Jan" for a `payableFrom` instant (D-074l). It is a local midnight of the market; half a day
 * later is the same calendar date in UTC for any zone within 12 hours, whatever the viewer's zone.
 */
export function payableDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.parse(iso) + 12 * 3_600_000));
}

/** True while the waiting time is still running. */
export const isWaiting = (payableFrom: string | null | undefined, now: number): boolean =>
  !!payableFrom && Date.parse(payableFrom) > now;

export interface StoreAccountView {
  orderingLimited: boolean;
  usesOwnCouriers: boolean;
  account: { state: string } | null;
}

/**
 * What to say about the store's debt (D-074). Without amounts (no `settlements.view`): only that
 * ordering is limited. A store with no couriers of its own is not affected, so no warning.
 */
export function debtNotice(view: StoreAccountView): 'over' | 'warning' | 'limited' | null {
  if (!view.account) return view.orderingLimited ? 'limited' : null;
  if (!view.usesOwnCouriers) return null;
  if (view.account.state === 'OVER') return 'over';
  return view.account.state === 'WARNING' ? 'warning' : null;
}
