import { createHash } from 'node:crypto';

/**
 * Authorised ledger adjustments (T-SETTLEMENT-002 R8, settlement-lifecycle §3.1 and §6.1). Pure:
 * the template catalogue, its gates and the hash an approval is bound to.
 */

export const ADJUSTMENT_TEMPLATES = [
  'COMMISSION_UNDERCHARGED',
  'COMMISSION_OVERCHARGED',
  'MERCHANT_GOODWILL_CREDIT',
  'COURIER_GOODWILL_CREDIT',
  'COURIER_PAY_REDUCTION',
  'COURIER_RECEIVABLE_RECOVERY',
  'MERCHANT_RECEIVABLE_WRITE_OFF',
] as const;
export type AdjustmentTemplate = (typeof ADJUSTMENT_TEMPLATES)[number];

/** What the policy `ledger.adjustments` lists: the templates and the manual reversal. */
export const REVERSAL_ADJUSTMENT = 'REVERSAL';
export type AdjustmentKind = AdjustmentTemplate | typeof REVERSAL_ADJUSTMENT;

export const ADJUSTMENT_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'EXPIRED'] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];

export type PartyType = 'MERCHANT' | 'COURIER';

/**
 * Why a template cannot be enabled by policy:
 * - NOT_APPROVED: pay reductions are "later" (D-011, session 42);
 * - NO_ACCOUNT: the write-off has no approved expense account (settlement-lifecycle §12, question 7).
 */
export type TemplateGate = 'NOT_APPROVED' | 'NO_ACCOUNT';

export interface TemplateSpec {
  readonly template: AdjustmentTemplate;
  /** Null when no posting rule exists (no account to post to). */
  readonly ruleKey: string | null;
  readonly partyType: PartyType;
  readonly gate: TemplateGate | null;
}

const spec = (
  template: AdjustmentTemplate,
  partyType: PartyType,
  gate: TemplateGate | null = null,
): TemplateSpec => ({
  template,
  ruleKey: gate === 'NO_ACCOUNT' ? null : `adjustment.${template.toLowerCase()}`,
  partyType,
  gate,
});

export const TEMPLATE_SPECS: Readonly<Record<AdjustmentTemplate, TemplateSpec>> = Object.freeze({
  COMMISSION_UNDERCHARGED: spec('COMMISSION_UNDERCHARGED', 'MERCHANT'),
  COMMISSION_OVERCHARGED: spec('COMMISSION_OVERCHARGED', 'MERCHANT'),
  MERCHANT_GOODWILL_CREDIT: spec('MERCHANT_GOODWILL_CREDIT', 'MERCHANT'),
  COURIER_GOODWILL_CREDIT: spec('COURIER_GOODWILL_CREDIT', 'COURIER'),
  COURIER_PAY_REDUCTION: spec('COURIER_PAY_REDUCTION', 'COURIER', 'NOT_APPROVED'),
  // D-038: allowed only where settlement.courier_receivable_offset is enabled (checked by the service).
  COURIER_RECEIVABLE_RECOVERY: spec('COURIER_RECEIVABLE_RECOVERY', 'COURIER'),
  MERCHANT_RECEIVABLE_WRITE_OFF: spec('MERCHANT_RECEIVABLE_WRITE_OFF', 'MERCHANT', 'NO_ACCOUNT'),
});

export const isTemplate = (value: string): value is AdjustmentTemplate =>
  Object.hasOwn(TEMPLATE_SPECS, value);

/** The kinds the policy may list: every gated template is refused by its schema. */
export const ENABLEABLE_KINDS: readonly AdjustmentKind[] = Object.freeze([
  ...ADJUSTMENT_TEMPLATES.filter((t) => TEMPLATE_SPECS[t].gate === null),
  REVERSAL_ADJUSTMENT,
]);

/**
 * Postings a manual reversal may never touch: settlement-owned ones reverse only through their own
 * workflow (a payout returned after success, a collection or statement void). Matches by kind
 * prefix and rule key, so a posting recorded before the registry is covered too.
 */
const SETTLEMENT_OWNED_PREFIXES = ['settlement.', 'payout.'] as const;
export function isSettlementOwned(posting: {
  kind: string;
  ruleKey: string | null;
  sourceType: string;
}): boolean {
  return (
    SETTLEMENT_OWNED_PREFIXES.some(
      (p) => posting.kind.startsWith(p) || (posting.ruleKey ?? '').startsWith(p),
    ) || posting.sourceType.startsWith('settlement_')
  );
}

/**
 * The only postings a manual reversal may undo: the posting of an authorised adjustment. Business
 * postings (refunds, cash reviews, accruals, online events) are corrected through their owning
 * module, whose state a ledger-only reversal would leave behind; a reversal is never reversed.
 */
export function isReversibleByAdjustment(posting: {
  sourceType: string;
  reversesId: string | null;
}): boolean {
  return posting.sourceType === 'ledger_adjustment' && posting.reversesId === null;
}

export interface AdjustmentTerms {
  id: string;
  marketId: string;
  currency: string;
  /** The template, or `REVERSAL`. */
  kind: AdjustmentKind;
  ruleVersion: number | null;
  partyType: PartyType | null;
  partyId: string | null;
  amountMinor: bigint;
  reversesTransactionId: string | null;
  reason: string;
  evidenceFileId: string | null;
}

/** SHA-256 of the terms an approval is bound to; the approver re-reads and compares it. */
export function approvalHash(t: AdjustmentTerms): string {
  const canonical = [
    t.id,
    t.marketId,
    t.currency,
    t.kind,
    t.ruleVersion,
    t.partyType,
    t.partyId,
    t.amountMinor.toString(),
    t.reversesTransactionId,
    t.reason,
    t.evidenceFileId,
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
