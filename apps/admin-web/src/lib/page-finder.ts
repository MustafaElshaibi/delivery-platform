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

/** The pages this person may open whose name holds every word typed; names that start so first. */
export function findPages(
  t: Messages,
  profile: { permissions: string[] },
  text: string,
): MenuPage[] {
  const words = plain(text).split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  const pages = [...groupsFor(MENU, profile), ...groupsFor(FINANCE_TABS, profile)]
    .flatMap((group) => group.pages)
    .filter((page) => !seen.has(page.to) && seen.add(page.to));
  const starts = (page: MenuPage) => plain(page.label(t)).startsWith(words[0] ?? '');
  return pages
    .filter((page) => words.every((word) => plain(page.label(t)).includes(word)))
    .sort((a, b) => Number(starts(b)) - Number(starts(a)));
}

/** "#1042", "١٠٤٢" → "1042"; null for anything that is not an order number. */
export const orderNumberIn = (text: string): string | null =>
  /^#?([1-9][0-9]{0,15})$/.exec(toAsciiDigits(text).replace(/\s/g, ''))?.[1] ?? null;
