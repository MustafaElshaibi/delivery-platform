import { useLocation, useMatch } from '@tanstack/react-router';
import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';

/**
 * What was typed or chosen on a visited page, by history entry, so that Back finds the page as it
 * was left and a fresh visit starts empty. In memory of this tab only: a search may be a name or
 * a phone number, which must not reach the address or the browser's storage
 * (docs/data-protection.md). Effects never run on the server, so nothing is shared there, and
 * signing out loads a new page, which forgets all of it.
 */
const kept = new Map<string, unknown>();
let handedOver: { name: string; value: string } | null = null;

/** Gives the page about to open its first search text (the quick finder). */
export function handOver(name: string, value: string) {
  handedOver = { name, value };
}

/** `useState` that Back remembers. `name` is unique within the page. */
export function useKeptState<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const entry = useLocation({ select: (l) => l.state.__TSR_key ?? l.state.key ?? '' });
  // The page this belongs to: on the way out the address is already the next page's.
  const page = useMatch({ strict: false, select: (m) => m.pathname });
  const key = `${entry}:${page}:${name}`;
  const state = useState<T>(() => {
    if (kept.has(key)) return kept.get(key) as T;
    return handedOver?.name === name ? (handedOver.value as T) : initial;
  });
  const [value] = state;
  useEffect(() => {
    kept.set(key, value);
    if (handedOver?.name === name) handedOver = null;
  }, [key, name, value]);
  return state;
}
