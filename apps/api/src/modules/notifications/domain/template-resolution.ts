import type { TemplateLocale, TemplateScope } from './template-registry.js';

/**
 * Which template wins (T-NOTIFY-002, ADR-0037). Locale first, then scope: for each language in
 * order (requested, the market's default, `ar`, `en`) the most specific scope is taken (market,
 * then country, then global). A reader sees the first language they can read; inside it the
 * more local text wins.
 */
export interface ResolutionContext {
  requestedLocale?: string | null | undefined;
  marketDefaultLanguage?: string | null | undefined;
  marketId?: string | null | undefined;
  country?: string | null | undefined;
}

export interface Slot {
  locale: string;
  scope: TemplateScope;
  country: string | null;
  marketId: string | null;
}

const LOCALES: readonly string[] = ['ar', 'en'];

/** The languages to try, without duplicates and only those the platform has. */
export function localeChain(context: ResolutionContext): TemplateLocale[] {
  const chain: TemplateLocale[] = [];
  for (const candidate of [context.requestedLocale, context.marketDefaultLanguage, 'ar', 'en']) {
    const locale = candidate?.toLowerCase();
    if (locale && LOCALES.includes(locale) && !chain.includes(locale as TemplateLocale)) {
      chain.push(locale as TemplateLocale);
    }
  }
  return chain;
}

/** How specific a slot is for this context; null when it does not apply. */
function scopeRank(slot: Slot, context: ResolutionContext): number | null {
  if (slot.scope === 'MARKET') {
    return context.marketId && slot.marketId === context.marketId ? 0 : null;
  }
  if (slot.scope === 'COUNTRY') {
    return context.country && slot.country === context.country ? 1 : null;
  }
  return 2;
}

/** The applicable slots in the order they are tried. */
export function orderSlots<T extends Slot>(slots: readonly T[], context: ResolutionContext): T[] {
  const chain = localeChain(context);
  return slots
    .map((slot) => ({
      slot,
      rank: scopeRank(slot, context),
      at: chain.indexOf(slot.locale as TemplateLocale),
    }))
    .filter((x): x is { slot: T; rank: number; at: number } => x.rank !== null && x.at >= 0)
    .sort((a, b) => a.at - b.at || a.rank - b.rank)
    .map((x) => x.slot);
}
