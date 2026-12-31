import type { AnyPostingRule } from './rule.js';

/** True when the production gate refuses a first posting by this rule (D-055). */
export const refusedInProduction = (
  rule: Pick<AnyPostingRule, 'productionGate' | 'review'>,
): boolean =>
  rule.productionGate === 'NEEDS_APPROVAL' && rule.review.status !== 'ACCOUNTING_APPROVED';
