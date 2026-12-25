/**
 * T-PAY-CASH-005: what the courier should bring as change, from what the customer said they will
 * pay with and the cash to collect now. A stored amount equal to the order's original total means
 * "the exact amount", a choice and not a number: after any amendment it is the current cash to
 * collect with no change. Otherwise nothing is shown when not said, when there is no cash to
 * collect, or when the note no longer covers the total.
 */
export function changeFor(
  paysWithMinor: bigint | null,
  cashToCollectMinor: bigint,
  originalTotalMinor: bigint,
): { customerPaysWithMinor: string | null; changeNeededMinor: string | null } {
  const paysWith = paysWithMinor === originalTotalMinor ? cashToCollectMinor : paysWithMinor;
  if (paysWith === null || cashToCollectMinor <= 0n || paysWith < cashToCollectMinor) {
    return { customerPaysWithMinor: null, changeNeededMinor: null };
  }
  return {
    customerPaysWithMinor: paysWith.toString(),
    changeNeededMinor: (paysWith - cashToCollectMinor).toString(),
  };
}
