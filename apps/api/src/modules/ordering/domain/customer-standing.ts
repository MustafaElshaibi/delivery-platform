/**
 * D-021 "established customer" (policy `customer.cash_orders`): enough COMPLETED orders and an
 * old-enough account. One definition, used by the cash-order limit and by the delivery PIN risk
 * rule (D-025), so the two never drift apart. Pure.
 */
export function isEstablishedCustomer(
  policy: { establishedAfterCompletedOrders: number; minAccountAgeDays: number },
  history: { completedOrders: number; accountCreatedAt: Date; now: Date },
): boolean {
  const ageDays = (history.now.getTime() - history.accountCreatedAt.getTime()) / 86_400_000;
  return (
    history.completedOrders >= policy.establishedAfterCompletedOrders &&
    ageDays >= policy.minAccountAgeDays
  );
}
