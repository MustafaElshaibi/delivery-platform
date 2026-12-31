import { refusedInProduction } from './gate.js';
import type { AnyPostingRule } from './rule.js';

/** What a market has switched on, as far as it decides which posting rules it would use. */
export interface MarketPostingUse {
  cashOnDelivery: boolean;
  card: boolean;
  /** Online orders delivered by the store's own courier (D-056). */
  onlineStoreCourier: boolean;
  adjustments: boolean;
  officeCash: boolean;
  /** Wrong or missing item claims (T-PAYMENT-009). */
  itemClaims: boolean;
}

const CASH = /^(cash\.|refund\.disbursed\.cash$|refund\.liability\.cash_overpayment$)/;
const CARD =
  /^(online\.|provider\.|refund\.disbursed$|refund\.liability\.(prepayment|completed|unapplied_receipt)$)/;

/**
 * Whether a market with these switches would post by this rule (settlement-lifecycle §8.3). A rule
 * no pattern names counts as used, so a new rule is never left out of the review by accident.
 */
export function ruleUsed(key: string, use: MarketPostingUse): boolean {
  if (key === 'online.order_completed.merchant_courier') return use.card && use.onlineStoreCourier;
  if (key.startsWith('refund.liability.item_claim_')) return use.itemClaims;
  if (CASH.test(key)) return use.cashOnDelivery;
  if (CARD.test(key)) return use.card;
  if (key.startsWith('adjustment.')) return use.adjustments;
  if (key.startsWith('office.')) return use.officeCash;
  return true;
}

/**
 * The rules in use that no accountant has approved, by key. Both sides of the gate count: an
 * `ALWAYS_POSTS` rule is never refused, so activation is where its review is enforced.
 */
export function unapprovedRules(
  rules: readonly AnyPostingRule[],
  use: MarketPostingUse,
): { keys: string[]; refusedByGate: number } {
  const current = new Map<string, AnyPostingRule>();
  for (const rule of rules) {
    const known = current.get(rule.key);
    if (!known || known.version < rule.version) current.set(rule.key, rule);
  }
  const unapproved = [...current.values()].filter(
    (r) => r.review.status !== 'ACCOUNTING_APPROVED' && ruleUsed(r.key, use),
  );
  return {
    keys: unapproved.map((r) => r.key).sort(),
    refusedByGate: unapproved.filter(refusedInProduction).length,
  };
}

/**
 * The rules that would complete an online order of a branch: an order whose branch can use either
 * courier needs both (D-055, D-056).
 */
export function onlineCompletionRules(
  deliveryMode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM',
): string[] {
  const platform = 'online.order_completed.platform_courier';
  const store = 'online.order_completed.merchant_courier';
  if (deliveryMode === 'PLATFORM_ONLY') return [platform];
  return deliveryMode === 'STORE_ONLY' ? [store] : [platform, store];
}
