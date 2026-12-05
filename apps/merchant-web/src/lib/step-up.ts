/**
 * When an action is refused because identity was not proved recently (T-AUTH-018), the app opens
 * one confirmation dialog; the person then repeats the action.
 */
export const STEP_UP_EVENT = 'dp:step-up';

export type StepUpMethod = 'totp' | 'password';

/** The method asked for, if this result is a refusal that confirming identity would fix. */
export function stepUpNeeded(result: unknown): StepUpMethod | null {
  const error = (result as { ok?: unknown; error?: { code?: unknown; details?: unknown } } | null)
    ?.error;
  if (error?.code !== 'RECENT_AUTH_REQUIRED') return null;
  const details = Array.isArray(error.details) ? (error.details as { issue?: unknown }[]) : [];
  return details.some((d) => d.issue === 'password') ? 'password' : 'totp';
}

export function askStepUp(result: unknown): void {
  const method = stepUpNeeded(result);
  if (method) window.dispatchEvent(new CustomEvent(STEP_UP_EVENT, { detail: method }));
}
