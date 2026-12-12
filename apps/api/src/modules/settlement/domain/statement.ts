import type { AccountCode } from '../../ledger/account-catalogue.public.js';

/**
 * Settlement statements (ADR-0038, settlement-lifecycle §4). Framework-free. A position is signed
 * from the platform's side: positive = the platform owes the party. The signed effect of a ledger
 * entry on it is credit minus debit on every stream account (payable Cr +, receivable Dr −).
 */
export const STREAMS = ['MERCHANT', 'COURIER_EARNINGS'] as const;
export type Stream = (typeof STREAMS)[number];
export type PartyType = 'MERCHANT' | 'COURIER';

export interface StreamSpec {
  partyType: PartyType;
  /** The accounts a statement of this stream settles. Courier cash in hand is never one. */
  codes: readonly AccountCode[];
}

export const STREAM_SPECS: Record<Stream, StreamSpec> = {
  MERCHANT: { partyType: 'MERCHANT', codes: ['merchant_payable', 'merchant_receivable'] },
  // courier_receivable joins only under D-038, whose approved default keeps offsetting off.
  COURIER_EARNINGS: { partyType: 'COURIER', codes: ['courier_payable'] },
};

export const STATEMENT_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'PAYOUT_PROCESSING',
  'PARTIALLY_PAID',
  'PAYOUT_FAILED',
  'PAYOUT_UNKNOWN',
  'PAID',
  'CARRIED_FORWARD',
  'VOIDED',
] as const;
export type StatementStatus = (typeof STATEMENT_STATUSES)[number];

/** Still being decided: it may change or be voided, so the party does not see it yet. */
export const OPEN_DRAFT_STATUSES: readonly StatementStatus[] = ['DRAFT', 'PENDING_APPROVAL'];
export const PARTY_VISIBLE_STATUSES: readonly StatementStatus[] = STATEMENT_STATUSES.filter(
  (s) => !OPEN_DRAFT_STATUSES.includes(s) && s !== 'VOIDED',
);

export type Side = 'DEBIT' | 'CREDIT';
export const effectOf = (side: Side, amountMinor: bigint): bigint =>
  side === 'CREDIT' ? amountMinor : -amountMinor;

export interface StatementTotals {
  broughtForwardMinor: bigint;
  periodNetMinor: bigint;
  netMinor: bigint;
  payableMinor: bigint;
  receivableMinor: bigint;
}

export function totalsOf(
  lines: readonly { lineType: 'ENTRY' | 'BROUGHT_FORWARD'; effectMinor: bigint }[],
): StatementTotals {
  const sum = (type: 'ENTRY' | 'BROUGHT_FORWARD') =>
    lines.filter((l) => l.lineType === type).reduce((total, l) => total + l.effectMinor, 0n);
  const broughtForwardMinor = sum('BROUGHT_FORWARD');
  const periodNetMinor = sum('ENTRY');
  const netMinor = broughtForwardMinor + periodNetMinor;
  return {
    broughtForwardMinor,
    periodNetMinor,
    netMinor,
    payableMinor: netMinor > 0n ? netMinor : 0n,
    receivableMinor: netMinor < 0n ? -netMinor : 0n,
  };
}

/** The parts of the §4.5 invariant for one party, market and stream. */
export interface PositionParts {
  /** L: the party's signed ledger position over the stream accounts. */
  ledgerMinor: bigint;
  /** Σ (net − paid + collected) of approved-onwards statements not carried by an approved one. */
  openOutstandingMinor: bigint;
  /** Σ period net of drafts (their brought-forward is still counted on its source). */
  draftPeriodNetMinor: bigint;
  /** Σ effects of entries no statement has claimed. */
  unclaimedMinor: bigint;
}

/** Zero when the books and the statements agree. */
export const invariantDifference = (p: PositionParts): bigint =>
  p.ledgerMinor - (p.openOutstandingMinor + p.draftPeriodNetMinor + p.unclaimedMinor);
