/**
 * State of each courier payout rule version at an instant (T-DELIVERY-010), mirroring the API's
 * selection: within one scope, the highest version whose window contains the instant is in force;
 * other started versions are replaced or ended; versions starting later are scheduled.
 */
export type RuleState = 'CURRENT' | 'SUPERSEDED' | 'ENDED' | 'SCHEDULED';

interface RuleLike {
  id: string;
  scope: string;
  scopeId: string;
  version: number;
  validFrom: string;
  validUntil: string | null;
}

export function ruleStates(rules: readonly RuleLike[], now: number): Map<string, RuleState> {
  const valid = (r: RuleLike) =>
    Date.parse(r.validFrom) <= now && (r.validUntil === null || Date.parse(r.validUntil) > now);
  const current = new Map<string, RuleLike>();
  for (const r of rules) {
    if (!valid(r)) continue;
    const key = `${r.scope}:${r.scopeId}`;
    const best = current.get(key);
    if (!best || r.version > best.version) current.set(key, r);
  }
  const states = new Map<string, RuleState>();
  for (const r of rules) {
    if (Date.parse(r.validFrom) > now) states.set(r.id, 'SCHEDULED');
    else if (current.get(`${r.scope}:${r.scopeId}`)?.id === r.id) states.set(r.id, 'CURRENT');
    else if (r.validUntil !== null && Date.parse(r.validUntil) <= now) states.set(r.id, 'ENDED');
    else states.set(r.id, 'SUPERSEDED');
  }
  return states;
}

/** Order of scopes on screen: market first, then cities, then zones. */
export const SCOPE_ORDER: Record<string, number> = {
  MARKET: 0,
  CITY: 1,
  SERVICE_AREA: 2,
  COURIER: 3,
};
