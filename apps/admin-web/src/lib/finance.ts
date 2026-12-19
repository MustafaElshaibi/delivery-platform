/**
 * Finance helpers (R10). Pure functions, so the rules the pages rely on are unit tested:
 * the four-eyes check, which actions a payout or statement offers, and currency digits.
 * The API enforces all of it; this only decides what to show.
 */
import { formatMinor } from './money';

/** Minor-unit digits per currency (D-003a: 0, 2 or 3). Unknown codes return null. */
const EXPONENTS: Record<string, number> = {
  YER: 2,
  SAR: 2,
  AED: 2,
  USD: 2,
  EUR: 2,
  EGP: 2,
  OMR: 3,
  KWD: 3,
  BHD: 3,
  JOD: 3,
  JPY: 0,
};

export function currencyExponent(currency: string): number | null {
  return EXPONENTS[currency] ?? null;
}

/** "12,345.67 YER"; an unknown currency shows raw minor units so nothing is misread. */
export function moneyText(minor: string, currency: string, exponent?: number | null): string {
  const digits = exponent ?? currencyExponent(currency);
  return digits === null
    ? `${minor} ${currency} (minor units)`
    : `${formatMinor(minor, digits)} ${currency}`;
}

/** True when the second step of a pair must wait for someone else. */
export function sameActor(viewerId: string, firstActorId: string | null | undefined): boolean {
  return Boolean(firstActorId) && viewerId === firstActorId;
}

export type FinanceFormKind = 'approve' | 'reason' | 'reference' | 'plain';

export interface ActionSpec {
  action: string;
  /** Permission that shows the button. */
  permission: string;
  /** Extra permission the API also needs (cancel of an approved payout). */
  alsoPermission?: string;
  kind: FinanceFormKind;
  /** Field on the row naming the person who did the first half of a four-eyes pair. */
  firstActor?: 'preparedBy' | 'executedBy' | 'submittedBy' | 'proposedBy' | 'recordedBy';
  danger?: boolean;
}

/** What a payout offers in each status (settlement-lifecycle §5.1, §5.2, §5.3). */
export function payoutActions(
  status: string,
  method: string,
  opts: { callStarted?: boolean; hasReturnProposal?: boolean } = {},
): ActionSpec[] {
  const manual = method !== 'PROVIDER';
  switch (status) {
    case 'PREPARED':
      return [
        {
          action: 'payout.approve',
          permission: 'payouts.approve',
          kind: 'approve',
          firstActor: 'preparedBy',
        },
        {
          action: 'payout.reject',
          permission: 'payouts.approve',
          kind: 'reason',
          firstActor: 'preparedBy',
          danger: true,
        },
        { action: 'payout.cancel', permission: 'payouts.propose', kind: 'reason', danger: true },
      ];
    case 'APPROVED':
      return [
        manual
          ? { action: 'payout.markSent', permission: 'payouts.execute', kind: 'reference' }
          : { action: 'payout.execute', permission: 'payouts.execute', kind: 'plain' },
        {
          action: 'payout.cancel',
          permission: 'payouts.propose',
          alsoPermission: 'payouts.approve',
          kind: 'reason',
          danger: true,
        },
      ];
    case 'PROCESSING':
    case 'UNKNOWN': {
      const list: ActionSpec[] = manual
        ? [
            {
              action: 'payout.confirm',
              permission: 'payouts.execute',
              kind: 'reference',
              firstActor: 'executedBy',
            },
            {
              action: 'payout.reportFailed',
              permission: 'payouts.execute',
              kind: 'reference',
              firstActor: 'executedBy',
              danger: true,
            },
          ]
        : [{ action: 'payout.recheck', permission: 'payouts.reconcile', kind: 'plain' }];
      if (manual && status === 'PROCESSING') {
        list.push({ action: 'payout.reportUnknown', permission: 'payouts.execute', kind: 'plain' });
      }
      if (!manual && status === 'PROCESSING' && !opts.callStarted) {
        list.push({
          action: 'payout.cancelUnsent',
          permission: 'payouts.approve',
          kind: 'reason',
          firstActor: 'executedBy',
          danger: true,
        });
      }
      if (!manual && status === 'UNKNOWN') {
        list.push({
          action: 'payout.notFoundPropose',
          permission: 'payouts.reconcile',
          kind: 'reason',
        });
        list.push({
          action: 'payout.notFoundApprove',
          permission: 'payouts.reconcile',
          kind: 'plain',
          firstActor: 'executedBy',
        });
      }
      return list;
    }
    case 'SUCCEEDED': {
      const list: ActionSpec[] = [];
      if (method !== 'CASH') {
        list.push({
          action: 'payout.fee',
          permission: 'payouts.execute',
          kind: 'reference',
          firstActor: 'executedBy',
        });
        list.push({
          action: 'payout.returnPropose',
          permission: 'payouts.reconcile',
          kind: 'reference',
        });
      }
      return list;
    }
    default:
      return [];
  }
}

/** What a statement offers in each status. `outstanding` flags are computed from its counters. */
export function statementActions(
  status: string,
  opts: { payableLeft: boolean; receivableLeft: boolean },
): ActionSpec[] {
  const list: ActionSpec[] = [];
  if (status === 'DRAFT') {
    list.push({ action: 'statement.submit', permission: 'settlements.prepare', kind: 'approve' });
    list.push({
      action: 'statement.void',
      permission: 'settlements.prepare',
      kind: 'reason',
      danger: true,
    });
  }
  if (status === 'PENDING_APPROVAL') {
    list.push({
      action: 'statement.approve',
      permission: 'settlements.approve',
      kind: 'approve',
      firstActor: 'submittedBy',
    });
    list.push({
      action: 'statement.return',
      permission: 'settlements.approve',
      kind: 'reason',
      firstActor: 'submittedBy',
      danger: true,
    });
  }
  if (['APPROVED', 'PARTIALLY_PAID', 'PAYOUT_FAILED'].includes(status)) {
    if (opts.payableLeft)
      list.push({ action: 'payout.prepare', permission: 'payouts.propose', kind: 'plain' });
    if (opts.receivableLeft)
      list.push({ action: 'collection.record', permission: 'payouts.execute', kind: 'plain' });
  }
  return list;
}

/** Stable codes that mean "the row changed under you": the page refetches it. */
export const STALE_CODES = new Set([
  'SETTLEMENT_VERSION_CONFLICT',
  'SETTLEMENT_HASH_MISMATCH',
  'PAYOUT_VERSION_CONFLICT',
  'PAYOUT_HASH_MISMATCH',
  'PAYOUT_MATERIAL_CHANGE',
  'ADJUSTMENT_VERSION_CONFLICT',
  'ADJUSTMENT_HASH_MISMATCH',
  'SETTLEMENT_NOT_DRAFT',
  'SETTLEMENT_NOT_PENDING_APPROVAL',
  'PAYOUT_STATE',
  'ADJUSTMENT_STATE',
  'COLLECTION_STATE',
]);

/** Amount still payable on a statement: payable − reserved − paid (never negative). */
export function payableLeft(s: {
  payableMinor: string;
  reservedMinor: string;
  paidMinor: string;
}): bigint {
  const left = BigInt(s.payableMinor) - BigInt(s.reservedMinor) - BigInt(s.paidMinor);
  return left > 0n ? left : 0n;
}

/** Receivable not yet collected. */
export function receivableLeft(s: { receivableMinor: string; collectedMinor: string }): bigint {
  const left = BigInt(s.receivableMinor) - BigInt(s.collectedMinor);
  return left > 0n ? left : 0n;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

interface FieldSpec {
  version?: boolean;
  hash?: 'contentHash' | 'approvalHash';
  reason?: boolean;
  /** The body field that carries the typed reference. */
  ref?: 'externalReference' | 'evidenceReference' | 'reference';
  fee?: boolean;
}

/** What each action sends, matching the API's DTOs (api-contracts.md). */
export const ACTION_FIELDS: Record<string, FieldSpec> = {
  'statement.submit': { version: true, hash: 'contentHash' },
  'statement.approve': { version: true, hash: 'contentHash' },
  'statement.return': { version: true, hash: 'contentHash', reason: true },
  'statement.void': { version: true, hash: 'contentHash', reason: true },
  'payout.approve': { version: true, hash: 'approvalHash' },
  'payout.reject': { version: true, reason: true },
  'payout.cancel': { version: true, reason: true },
  'payout.cancelUnsent': { version: true, reason: true },
  'payout.notFoundPropose': { version: true, reason: true },
  'payout.markSent': { version: true, ref: 'externalReference' },
  'payout.confirm': { version: true, ref: 'evidenceReference' },
  'payout.reportFailed': { version: true, ref: 'evidenceReference' },
  'payout.returnPropose': { version: true, ref: 'evidenceReference' },
  'payout.fee': { version: true, ref: 'reference', fee: true },
  'payout.reportUnknown': { version: true },
  'payout.execute': { version: true },
  'payout.recheck': { version: true },
  'payout.notFoundApprove': { version: true },
  'payout.returnApprove': { version: true },
  'destination.verify': {},
  'destination.reject': { reason: true },
  'destination.retire': { reason: true },
  'collection.confirm': {},
  'collection.reject': { reason: true },
  'adjustment.approve': { version: true, hash: 'approvalHash' },
  'adjustment.reject': { version: true, reason: true },
};

export interface ActionRow {
  version?: number;
  contentHash?: string;
  approvalHash?: string;
}

/** The request body for an action, from the row it acts on and what the person typed. */
export function buildBody(
  action: string,
  row: ActionRow,
  input: { reason?: string; reference?: string; feeMinor?: string },
): Record<string, unknown> {
  const spec = ACTION_FIELDS[action] ?? {};
  const body: Record<string, unknown> = {};
  if (spec.version && row.version !== undefined) body.expectedVersion = row.version;
  if (spec.hash) {
    const hash = row[spec.hash];
    if (hash) body.expectedHash = hash;
  }
  if (spec.reason) body.reason = (input.reason ?? '').trim();
  if (spec.ref) body[spec.ref] = (input.reference ?? '').trim();
  if (spec.fee) body.feeMinor = input.feeMinor ?? '';
  return body;
}

/** True when the form needs text before it may be sent. */
export function needsInput(action: string): { reason: boolean; reference: boolean; fee: boolean } {
  const spec = ACTION_FIELDS[action] ?? {};
  return { reason: Boolean(spec.reason), reference: Boolean(spec.ref), fee: Boolean(spec.fee) };
}
