import type { PayoutProviderOutcome } from '../domain/payout-provider.js';

/**
 * Runs a provider call with a deadline. Whatever goes wrong (a throw or the deadline) the answer is
 * UNKNOWN: the provider may have acted, so the payout is read later, never retried under another key.
 */
export async function boundedProviderCall(
  call: () => Promise<PayoutProviderOutcome>,
  timeoutSeconds: number,
  code = 'PROVIDER_ERROR',
): Promise<PayoutProviderOutcome> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<PayoutProviderOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ kind: 'UNKNOWN', code: 'PROVIDER_TIMEOUT' }),
      timeoutSeconds * 1000,
    );
  });
  try {
    return await Promise.race([
      call().catch((): PayoutProviderOutcome => ({ kind: 'UNKNOWN', code })),
      deadline,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Rejects when the call does not answer in time (a status read: the caller records an error). */
export async function withDeadline<T>(call: Promise<T>, timeoutSeconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('PROVIDER_TIMEOUT')), timeoutSeconds * 1000);
  });
  try {
    return await Promise.race([call, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
