/**
 * One spelling for searching (T-CATALOG-005). Arabic is often typed without hamza or dots
 * ("بقاله" for "بقالة"), so the query and the names are folded the same way before they are
 * compared. The database stores the names folded (`search_fold`, migration
 * `product_search`), and the customer app folds alike: `apps/customer-mobile/lib/core/l10n/text_search.dart`.
 */

const letters: readonly (readonly [string, string])[] = [
  ['أ', 'ا'],
  ['إ', 'ا'],
  ['آ', 'ا'],
  ['ٱ', 'ا'],
  ['ى', 'ي'],
  ['ی', 'ي'],
  ['ئ', 'ي'],
  ['ؤ', 'و'],
  ['ة', 'ه'],
  ['ک', 'ك'],
  ...Array.from({ length: 10 }, (_, i) => [String.fromCharCode(0x0660 + i), String(i)] as const),
];

/** Vowel marks and the stretching line, which carry no letter. */
const marks = [
  0x0640,
  0x0670,
  ...Array.from({ length: 0x065f - 0x064b + 1 }, (_, i) => 0x064b + i),
].map((code) => String.fromCharCode(code));

/** Every character that changes; the integration test holds `search_fold` to it. */
export const SEARCH_FOLDED: ReadonlyMap<string, string> = new Map<string, string>([
  ...letters,
  ...marks.map((m) => [m, ''] as const),
]);

export const foldForSearch = (text: string): string =>
  [...text.toLowerCase()].map((c) => SEARCH_FOLDED.get(c) ?? c).join('');

/** The words that must all be found, folded; a leading "ال" does not have to be there. */
export const searchWords = (query: string): string[] => [
  ...new Set(
    foldForSearch(query)
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w)),
  ),
];
