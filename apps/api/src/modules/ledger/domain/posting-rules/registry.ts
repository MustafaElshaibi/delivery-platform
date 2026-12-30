import { ADJUSTMENT_RULES } from './adjustment-rules.js';
import { ACCRUAL_RULES } from './accrual-rules.js';
import { CASH_RULES } from './cash-rules.js';
import { CLAIM_RULES } from './claim-rules.js';
import { OFFICE_CASH_RULES } from './office-cash-rules.js';
import { ONLINE_REFUND_RULES } from './online-refund-rules.js';
import { ONLINE_RULES } from './online-rules.js';
import type { AnyPostingRule } from './rule.js';
import { SETTLEMENT_RULES } from './settlement-rules.js';
import { assertRegistryValid } from './validate.js';

/**
 * The one registry of posting rules (ADR-0038). Frozen; `ruleFor` and `currentVersion` are the
 * only lookups. Later slices append their rules here (R2 merchant courier, R3 accruals, R8
 * adjustments, R9 online P1–P12 and P3m); an existing (key, version) is never edited.
 */
export const POSTING_RULES: readonly AnyPostingRule[] = Object.freeze([
  ...CASH_RULES,
  ...ACCRUAL_RULES,
  ...ONLINE_RULES,
  ...ONLINE_REFUND_RULES,
  ...SETTLEMENT_RULES,
  ...ADJUSTMENT_RULES,
  ...CLAIM_RULES,
  ...OFFICE_CASH_RULES,
]);

export function ruleFor(
  key: string,
  version: number,
  rules: readonly AnyPostingRule[] = POSTING_RULES,
): AnyPostingRule | undefined {
  return rules.find((r) => r.key === key && r.version === version);
}

/** The highest version of a key (what a first posting uses). */
export function currentVersion(
  key: string,
  rules: readonly AnyPostingRule[] = POSTING_RULES,
): AnyPostingRule | undefined {
  return rules
    .filter((r) => r.key === key)
    .reduce<AnyPostingRule | undefined>((a, r) => (a && a.version > r.version ? a : r), undefined);
}

/** Startup check: a broken rule throws and the process stops. */
export function validatePostingRegistry(rules: readonly AnyPostingRule[] = POSTING_RULES): void {
  assertRegistryValid(rules);
}
