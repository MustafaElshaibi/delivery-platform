import { createHash } from 'node:crypto';
import type { StatementStatus } from './statement.js';

/**
 * Payouts (settlement-lifecycle §5). Framework-free: the state names, the approval hash and the
 * derivation of a statement's status from its counters and payouts (§4.1).
 */
export const PAYOUT_METHODS = ['BANK_TRANSFER', 'CASH', 'PROVIDER'] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];

export const PAYOUT_STATUSES = [
  'PREPARED',
  'APPROVED',
  'PROCESSING',
  'UNKNOWN',
  'SUCCEEDED',
  'FAILED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'RETURNED',
] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

/** Not yet resolved: the statement's amount stays reserved. */
const LIVE: readonly PayoutStatus[] = ['PREPARED', 'APPROVED', 'PROCESSING'];

/** A statement can take a new payout in these states (an unknown payout blocks it). */
export const PAYABLE_STATEMENT_STATUSES: readonly StatementStatus[] = [
  'APPROVED',
  'PAYOUT_PROCESSING',
  'PARTIALLY_PAID',
  'PAYOUT_FAILED',
];

/** Debit lines per posting; the ledger caps a transaction at 100 lines. */
export const MAX_ALLOCATIONS = 50;

export interface DerivationInput {
  payableMinor: bigint;
  receivableMinor: bigint;
  paidMinor: bigint;
  collectedMinor: bigint;
  /** The statuses of every payout allocated to the statement, oldest first. */
  payouts: readonly PayoutStatus[];
}

/** The §4.1 precedence. */
export function derivedStatementStatus(s: DerivationInput): StatementStatus {
  if (s.payableMinor === s.paidMinor && s.receivableMinor === s.collectedMinor) return 'PAID';
  if (s.payouts.includes('UNKNOWN')) return 'PAYOUT_UNKNOWN';
  if (s.payouts.some((p) => LIVE.includes(p))) return 'PAYOUT_PROCESSING';
  if (s.payouts.at(-1) === 'FAILED') return 'PAYOUT_FAILED';
  if (s.paidMinor > 0n) return 'PARTIALLY_PAID';
  return 'APPROVED';
}

/**
 * The statuses to set, in order, to get from `current` to `target`. An unknown statement is
 * reconciled through PAYOUT_PROCESSING first (§4.1), which the database trigger requires.
 */
export function statusPath(current: StatementStatus, target: StatementStatus): StatementStatus[] {
  if (current === target) return [];
  if (current === 'PAYOUT_UNKNOWN' && target !== 'PAYOUT_PROCESSING') {
    return ['PAYOUT_PROCESSING', target];
  }
  return [target];
}

export interface ApprovalTerms {
  payoutId: string;
  partyType: string;
  partyId: string;
  marketId: string;
  currency: string;
  method: string;
  amountMinor: bigint;
  allocations: readonly { statementId: string; amountMinor: bigint }[];
  destinationId: string;
  destinationVersion: number;
}

/** SHA-256 of the terms an approval is bound to (§5.1). Allocation order does not matter. */
export function approvalHash(t: ApprovalTerms): string {
  const canonical = [
    t.payoutId,
    t.partyType,
    t.partyId,
    t.marketId,
    t.currency,
    t.method,
    t.amountMinor.toString(),
    [...t.allocations]
      .sort((a, b) => a.statementId.localeCompare(b.statementId))
      .map((a) => [a.statementId, a.amountMinor.toString()]),
    t.destinationId,
    t.destinationVersion,
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
