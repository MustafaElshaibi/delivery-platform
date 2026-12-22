import { createHash } from 'node:crypto';

/** Why money may not leave through a provider (ADR-0043). Stable codes, shown to staff. */
export const HOLD_CAUSES = [
  'DATABASE_IDENTITY_UNCONFIRMED',
  'DATABASE_IDENTITY_CHANGED',
  'MANUAL_HOLD',
  'STATE_UNDETERMINABLE',
] as const;
export type HoldCause = (typeof HOLD_CAUSES)[number];

export interface GateFacts {
  /** `system_identifier:timeline_id:database oid` of the database being read now. */
  currentIdentity: string;
  /** The last identity two people confirmed, if any. */
  confirmedIdentity: string | null;
  manualHold: boolean;
  /** Development and test only: a database nobody ever confirmed counts as confirmed. */
  unconfirmedIsOpen: boolean;
}

/** No cause means open. A different identity holds in every environment. */
export function holdCauses(facts: GateFacts): HoldCause[] {
  const causes: HoldCause[] = [];
  if (facts.confirmedIdentity === null) {
    if (!facts.unconfirmedIsOpen) causes.push('DATABASE_IDENTITY_UNCONFIRMED');
  } else if (facts.confirmedIdentity !== facts.currentIdentity) {
    causes.push('DATABASE_IDENTITY_CHANGED');
  }
  if (facts.manualHold) causes.push('MANUAL_HOLD');
  return causes;
}

/** Enough to tell two databases apart on a screen, without showing the cluster's identifiers. */
export const fingerprint = (identity: string): string =>
  createHash('sha256').update(identity).digest('hex').slice(0, 12);
