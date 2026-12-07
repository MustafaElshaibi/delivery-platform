import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { scrubAttributes, scrubText } from './redaction.js';

function sanitize(span: ReadableSpan): ReadableSpan {
  return {
    name: scrubText(span.name),
    kind: span.kind,
    spanContext: () => span.spanContext(),
    parentSpanContext: span.parentSpanContext,
    startTime: span.startTime,
    endTime: span.endTime,
    duration: span.duration,
    ended: span.ended,
    status: span.status.message
      ? { code: span.status.code, message: scrubText(span.status.message) }
      : span.status,
    attributes: scrubAttributes(span.attributes),
    links: span.links.map((link) => ({
      ...link,
      attributes: scrubAttributes(link.attributes ?? {}),
    })),
    events: span.events.map((event) => ({
      ...event,
      attributes: scrubAttributes(event.attributes ?? {}),
    })),
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

/** Every span is scrubbed on its way to the real exporter, whichever instrumentation made it. */
export class SanitizingSpanExporter implements SpanExporter {
  constructor(private readonly next: SpanExporter) {}

  export(...[spans, done]: Parameters<SpanExporter['export']>): void {
    this.next.export(spans.map(sanitize), done);
  }

  shutdown(): Promise<void> {
    return this.next.shutdown();
  }

  async forceFlush(): Promise<void> {
    await this.next.forceFlush?.();
  }
}
