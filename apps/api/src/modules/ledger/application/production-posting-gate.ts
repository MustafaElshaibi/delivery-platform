import { refusedInProduction } from '../domain/posting-rules/gate.js';
import type { PostingRuleGate } from './posting.service.js';

/**
 * The gate the running system uses (D-055). In production an unapproved rule that can wait is
 * refused; entries for money already moved always post. Outside production nothing is refused.
 */
export const productionPostingGate = (nodeEnv: string): PostingRuleGate => ({
  allows: (rule) => nodeEnv !== 'production' || !refusedInProduction(rule),
});
