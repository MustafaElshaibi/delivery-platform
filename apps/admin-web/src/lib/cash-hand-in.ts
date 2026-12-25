/** The total of the ticked orders, by BigInt on minor units (the API checks it again). */
export function selectionTotal(
  orders: readonly { paymentId: string; openMinor: string }[],
  selected: ReadonlySet<string>,
): string {
  return orders
    .reduce((sum, o) => (selected.has(o.paymentId) ? sum + BigInt(o.openMinor) : sum), 0n)
    .toString();
}

/**
 * What to send for a hand-in: the total, or less when the courier brought part of the newest
 * ticked order. Null when nothing is ticked or the entered amount is not between 1 and the total.
 */
export function handInRequest(
  orders: readonly { paymentId: string; openMinor: string }[],
  selected: ReadonlySet<string>,
  lessMinor: string | null,
): { paymentIds: string[]; amountMinor: string; allowPartlyCoveredOrder: boolean } | null {
  const paymentIds = orders.filter((o) => selected.has(o.paymentId)).map((o) => o.paymentId);
  if (paymentIds.length === 0) return null;
  const total = selectionTotal(orders, selected);
  const amountMinor = lessMinor ?? total;
  if (BigInt(amountMinor) <= 0n || BigInt(amountMinor) > BigInt(total)) return null;
  return { paymentIds, amountMinor, allowPartlyCoveredOrder: amountMinor !== total };
}
