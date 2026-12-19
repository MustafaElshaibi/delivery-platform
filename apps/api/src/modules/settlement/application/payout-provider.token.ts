import type { PayoutProvider } from '../domain/payout-provider.js';

/** Inject as `PayoutProvider | null`; null means provider payouts are disabled. */
export const PAYOUT_PROVIDER = Symbol('PAYOUT_PROVIDER');
export type ConfiguredPayoutProvider = PayoutProvider | null;
