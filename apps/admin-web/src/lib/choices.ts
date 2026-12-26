import type { Choice } from '../server/choices.functions';
import { toAsciiDigits } from './digits';
import { plain } from './page-finder';

/** One line of a picker, in the language of the page. */
export interface Option {
  id: string;
  name: string;
  /** Tells two of one name apart. */
  detail?: string | null;
}

const wordsOf = (text: string) => plain(text).split(/\s+/).filter(Boolean);

/** Whether the option holds every word typed, in its name or its detail. */
export function matches(option: Option, typed: string): boolean {
  const all = plain(`${option.name} ${option.detail ?? ''}`);
  return wordsOf(typed).every((word) => all.includes(word));
}

/** When the server is asked for a typed text, beyond the lines already on the page. */
export const askAlways = (typed: string) => typed.trim().length > 0;

/** The search of people needs two letters, or the last four digits of a phone. */
export function askForPeople(typed: string): boolean {
  const text = toAsciiDigits(typed).trim();
  if (!/^[+\d\s()-]+$/.test(text)) return text.length >= 2;
  return text.replace(/\D/g, '').length >= 4;
}

/** Orders are found by their whole number (8 digits) or by the customer's phone. */
export function askForOrders(typed: string): boolean {
  const text = toAsciiDigits(typed).trim();
  return /^#?[+\d\s()-]+$/.test(text) && text.replace(/\D/g, '').length >= 8;
}

/**
 * What the open list shows: the loaded lines that match, then what the server found beyond them.
 * The loaded ones come first and compare spellings more loosely than the server does.
 */
export function shown(loaded: readonly Option[], found: readonly Option[], typed: string) {
  if (!typed.trim()) return [...loaded];
  const near = loaded.filter((o) => matches(o, typed));
  const known = new Set(near.map((o) => o.id));
  return [...near, ...found.filter((o) => !known.has(o.id))];
}

/** The option that has focus after a key, or -1 where nothing can have it. */
export function step(active: number, by: number, length: number): number {
  if (length === 0) return -1;
  return Math.min(length - 1, Math.max(0, active + by));
}

/** A server row in the language of the page. */
export function toOption(
  row: Choice,
  words: { ar: boolean; unnamed: string; status: (status: string) => string | null },
): Option {
  const detail = words.ar ? (row.detailAr ?? row.detail) : row.detail;
  const status = row.status ? words.status(row.status) : null;
  return {
    id: row.id,
    name: (words.ar ? (row.nameAr ?? row.name) : row.name) || words.unnamed,
    detail: [detail, status].filter(Boolean).join(' · ') || null,
  };
}
