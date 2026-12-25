/**
 * What a store's debt to the platform does at its limit (D-074). Framework-free, BIGINT only.
 */
export type DebtState = 'NO_LIMIT' | 'OK' | 'WARNING' | 'OVER';

/** What an order at a branch meets: nothing, a platform courier instead, or a refusal. */
export type DebtEffect = 'NONE' | 'SKIP_STORE_COURIERS' | 'REFUSE';

/** Debt from the signed ledger position (positive: the platform owes the store). */
export const debtOf = (positionMinor: bigint): bigint => (positionMinor < 0n ? -positionMinor : 0n);

/** OVER at the limit itself; WARNING from `warnAtPercent` of it. A store that owes nothing is OK. */
export function debtState(
  debtMinor: bigint,
  limitMinor: bigint | null,
  warnAtPercent: number,
): DebtState {
  if (limitMinor === null) return 'NO_LIMIT';
  if (debtMinor === 0n) return 'OK';
  if (debtMinor >= limitMinor) return 'OVER';
  return debtMinor * 100n >= limitMinor * BigInt(warnAtPercent) ? 'WARNING' : 'OK';
}

/**
 * Only a branch with its own couriers is affected. A store-first branch keeps taking orders while
 * platform couriers can collect the cash (the market has a courier cash limit).
 */
export function debtEffect(
  deliveryMode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM',
  over: boolean,
  platformCanCollect: boolean,
): DebtEffect {
  if (!over || deliveryMode === 'PLATFORM_ONLY') return 'NONE';
  return deliveryMode === 'STORE_FIRST_THEN_PLATFORM' && platformCanCollect
    ? 'SKIP_STORE_COURIERS'
    : 'REFUSE';
}
