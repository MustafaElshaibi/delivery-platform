/** Pure helpers for store types (D-068). */

/** The type's name in the reader's language. */
export function storeTypeName(type: { name: string; nameAr: string }, locale: string): string {
  return locale === 'ar' ? type.nameAr : type.name;
}

/** The types a new branch of a merchant in this market may take. */
export function typesOfferedIn<
  T extends { status: string; markets: { marketId: string; enabled: boolean }[] },
>(types: readonly T[], marketId: string): T[] {
  return types.filter(
    (t) => t.status === 'ACTIVE' && t.markets.some((m) => m.marketId === marketId && m.enabled),
  );
}
