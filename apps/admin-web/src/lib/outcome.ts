import { isRedirect } from '@tanstack/react-router';
import type { Mutation } from '@tanstack/react-query';
import { stepUpNeeded } from './step-up';

/** How something the person asked for ended, told to the toasts (components/toaster.tsx). */
export type Outcome =
  | { kind: 'done' }
  /** The API answered with a refusal. */
  | { kind: 'refused'; error: { code: string; message: string } }
  /** No answer came: whether it was done is not known. */
  | { kind: 'lost' };

export const OUTCOME_EVENT = 'dp:outcome';

/**
 * What to say about a finished action; null when nothing needs saying. An action that only reads
 * or opens something sets `meta: { quiet: true }`: then only a lost answer is told. An action whose
 * page reports a lost answer itself has its own `onError`.
 */
export function outcomeOf(
  end: { result: unknown } | { error: unknown },
  mutation: Pick<Mutation, 'meta' | 'options'>,
): Outcome | null {
  if ('error' in end) {
    // A lost session goes to the sign-in page; that is not a failure to report.
    return isRedirect(end.error) || mutation.options.onError ? null : { kind: 'lost' };
  }
  const result = end.result as {
    ok?: unknown;
    error?: { code?: unknown; message?: unknown };
  } | null;
  if (result?.ok === false && typeof result.error?.code === 'string') {
    // The confirmation dialog explains this one.
    if (stepUpNeeded(result)) return null;
    const { code, message } = result.error;
    return { kind: 'refused', error: { code, message: String(message ?? code) } };
  }
  return result?.ok === true && !mutation.meta?.quiet ? { kind: 'done' } : null;
}

export function tell(outcome: Outcome | null): void {
  if (outcome) window.dispatchEvent(new CustomEvent(OUTCOME_EVENT, { detail: outcome }));
}

/** An error whose message is already in the reader's language. */
export class SaidError extends Error {}

/** The words to show for a failed read: ours if we wrote them, never the browser's or a library's. */
export const said = (error: unknown, otherwise: string): string =>
  error instanceof SaidError && error.message ? error.message : otherwise;
