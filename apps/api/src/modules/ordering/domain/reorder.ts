/** One line of an order as it ended, as the choices to make again (T-MOBILE-011). Pure. */
export interface OrderedLine {
  productId: string | null;
  variantId: string | null;
  /** Null when a chosen option was recorded without its id. */
  optionIds: string[] | null;
  productName: string;
  productNameAr: string | null;
  variantName: string | null;
  quantity: number;
  /** For one unit, with its options: only to say that the price changed. */
  unitPriceMinor: bigint;
}

interface Item {
  id: string;
  productId: string | null;
  variantId: string | null;
  productName: string;
  productNameAr: string | null;
  variantName: string | null;
  quantity: number;
  unitPriceMinor: bigint;
  options: readonly { optionId: string | null; priceMinor: bigint }[];
}

/**
 * The quantities are those of the latest revision where the order has one: what was removed
 * before acceptance is not added again, so the cart never holds more than the customer agreed to.
 */
export function orderedLines(
  items: readonly Item[],
  revised: readonly { orderItemId: string; quantity: number }[] | null,
): OrderedLine[] {
  const quantities = new Map(revised?.map((l) => [l.orderItemId, l.quantity]));
  return items.flatMap((item) => {
    const quantity = quantities.get(item.id) ?? item.quantity;
    if (quantity <= 0) return [];
    const optionIds = item.options.flatMap((o) => (o.optionId ? [o.optionId] : []));
    return [
      {
        productId: item.productId,
        variantId: item.variantId,
        optionIds: optionIds.length === item.options.length ? optionIds : null,
        productName: item.productName,
        productNameAr: item.productNameAr,
        variantName: item.variantName,
        quantity,
        unitPriceMinor: item.options.reduce((sum, o) => sum + o.priceMinor, item.unitPriceMinor),
      },
    ];
  });
}
