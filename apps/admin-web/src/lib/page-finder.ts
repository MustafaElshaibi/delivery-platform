import type { Messages } from '../i18n/messages.en';
import { toAsciiDigits } from './digits';
import { FINANCE_TABS, groupsFor, MENU, type MenuPage } from './menu';

/** Case, Arabic vowel marks and the spellings people mix (أ إ آ ا, ة ه, ى ي) do not matter. */
export const plain = (text: string) =>
  toAsciiDigits(text)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();

export interface FoundPage {
  to: MenuPage['to'];
  name: string;
}

/**
 * The pages this person may open whose name holds every word typed; names that start so first.
 * A page of finance carries the word, as "Overview" and "Reports" say little alone.
 */
export function findPages(
  t: Messages,
  profile: { permissions: string[] },
  text: string,
): FoundPage[] {
  const words = plain(text).split(/\s+/).filter(Boolean);
  const pages = new Map<string, FoundPage>();
  for (const { pages: group } of [
    ...groupsFor<{ pages: MenuPage[] }>(MENU, profile),
    ...groupsFor<{ pages: MenuPage[] }>(FINANCE_TABS, profile),
  ]) {
    for (const { to, label } of group) {
      const name = to.startsWith('/finance/') ? `${t.finance.nav}: ${label(t)}` : label(t);
      if (!pages.has(to)) pages.set(to, { to, name });
    }
  }
  const starts = ({ name }: FoundPage) => plain(name).startsWith(words[0] ?? '');
  return [...pages.values()]
    .filter(({ name }) => words.every((word) => plain(name).includes(word)))
    .sort((a, b) => Number(starts(b)) - Number(starts(a)));
}

/** "#1042", "١٠٤٢" → "1042"; null for anything that is not an order number. */
export const orderNumberIn = (text: string): string | null =>
  /^#?([1-9][0-9]{0,15})$/.exec(toAsciiDigits(text).replace(/\s/g, ''))?.[1] ?? null;
