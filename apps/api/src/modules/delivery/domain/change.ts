/**
 * T-PAY-CASH-005: what the courier should bring as change, from the note the customer said they
 * will pay with and the cash to collect now (an amendment may have changed it). Nothing is shown
 * when not said, when there is no cash to collect, or when the note no longer covers the total.
 */
export function changeFor(
  paysWithMinor: bigint | null,
  cashToCollectMinor: bigint,
): { customerPaysWithMinor: string | null; changeNeededMinor: string | null } {
  if (paysWithMinor === null || cashToCollectMinor <= 0n || paysWithMinor < cashToCollectMinor) {
    return { customerPaysWithMinor: null, changeNeededMinor: null };
  }
  return {
    customerPaysWithMinor: paysWithMinor.toString(),
    changeNeededMinor: (paysWithMinor - cashToCollectMinor).toString(),
  };
}
