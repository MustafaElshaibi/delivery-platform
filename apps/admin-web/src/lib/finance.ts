/**
 * Finance helpers (R10). Pure functions, so the rules the pages rely on are unit tested:
 * the four-eyes check, which actions a payout or statement offers, and currency digits.
 * The API enforces all of it; this only decides what to show.
 */
import { formatMinor, toMinor } from './money';

/**
 * "12,345.67 YER". The digits come from the platform's currency data (the markets list), never
 * from a copy in the UI: when they are not known the raw minor units are shown, so nothing is
 * misread by a factor of ten.
 */
export function moneyText(
  minor: string,
  currency: string,
  exponent: number | null | undefined,
): string {
  return exponent === null || exponent === undefined
    ? `${[minor, currency].filter(Boolean).join(' ')} (minor units)`
    : `${formatMinor(minor, exponent)} ${currency}`;
}

/**
 * A typed money amount to whole minor units. Never guesses the digits: without a known exponent,
 * or for zero or an amount with too many decimals, it returns null.
 */
export function amountToMinor(input: string, exponent: number | null | undefined): string | null {
  if (typeof exponent !== 'number') return null;
  const minor = toMinor(input, exponent);
  return minor && minor !== '0' ? minor : null;
}

/** Currency code to minor-unit digits, from market rows. */
export function exponentMap(
  markets: readonly { currencyCode: string; currencyExponent: number }[],
): Map<string, number> {
  return new Map(markets.map((m) => [m.currencyCode, m.currencyExponent]));
}

/** Currency digits from the market picker's list. A market without them adds nothing. */
export function marketExponents(
  markets: readonly { currency?: string | null; currencyExponent?: number | null }[],
): Map<string, number> {
  return exponentMap(
    markets.flatMap((m) =>
      m.currency && typeof m.currencyExponent === 'number'
        ? [{ currencyCode: m.currency, currencyExponent: m.currencyExponent }]
        : [],
    ),
  );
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
  input: { reason?: string; reference?: string; feeMinor?: string; evidenceFileId?: string },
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
  if (input.evidenceFileId && action === 'payout.returnPropose') {
    body.evidenceFileId = input.evidenceFileId;
  }
  return body;
}

/** The returned-payout proposal needs an evidence file (D-046 evidence rules). */
export const NEEDS_EVIDENCE_FILE = new Set(['payout.returnPropose']);

/** True when the form needs text before it may be sent. */
export function needsInput(action: string): { reason: boolean; reference: boolean; fee: boolean } {
  const spec = ACTION_FIELDS[action] ?? {};
  return { reason: Boolean(spec.reason), reference: Boolean(spec.ref), fee: Boolean(spec.fee) };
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

/** The icon beside a store's debt state (D-074): the text says it, the icon repeats it. */
export const debtStateIcon = (state: string): 'alert' | 'check' | 'info' =>
  state === 'OVER' || state === 'WARNING' ? 'alert' : state === 'OK' ? 'check' : 'info';
