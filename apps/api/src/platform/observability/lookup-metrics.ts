import { type Counter, metrics } from '@opentelemetry/api';

let inconclusive: Counter | undefined;

/**
 * `payments.lookup.inconclusive` (kind): the provider could not say whether it already holds a
 * refund or payout, so it stays held (ADR-0043). Counted on every occurrence, logged once.
 */
export function countInconclusiveLookup(kind: 'refund' | 'payout'): void {
  inconclusive ??= metrics
    .getMeter('delivery-platform')
    .createCounter('payments.lookup.inconclusive');
  inconclusive.add(1, { kind });
}
