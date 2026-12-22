import type { Attributes, BatchObservableResult, Observable } from '@opentelemetry/api';

/**
 * Observes a gauge whose series come from a grouped query. The SDK keeps reporting the last value
 * of a series that is no longer observed, so a group that has emptied is observed as 0; otherwise
 * its alert would never clear until the process restarts.
 */
export class GaugeSeries {
  private readonly seen = new Map<string, Attributes>();

  constructor(private readonly gauge: Observable) {}

  observe(result: BatchObservableResult, rows: { attributes: Attributes; value: number }[]): void {
    const current = new Set<string>();
    for (const { attributes, value } of rows) {
      const key = JSON.stringify(attributes);
      current.add(key);
      this.seen.set(key, attributes);
      result.observe(this.gauge, value, attributes);
    }
    for (const [key, attributes] of this.seen) {
      if (!current.has(key)) result.observe(this.gauge, 0, attributes);
    }
  }
}
