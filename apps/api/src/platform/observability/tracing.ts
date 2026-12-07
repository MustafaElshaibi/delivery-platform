import {
  type Attributes,
  context,
  type Histogram,
  metrics,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { captureError } from './error-reporting.js';

/**
 * Manual spans over the OpenTelemetry API only. Without a started SDK every call here is a no-op,
 * so application code never checks whether telemetry is enabled.
 */
const SCOPE = 'delivery-platform';

/** W3C trace headers of the active span, to carry a trace across the outbox and queues. */
export function traceCarrier(): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier;
}

/** `trace_id`/`span_id` for log lines (Pino mixin). */
export function traceLogFields(): Record<string, string> {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext ? { trace_id: spanContext.traceId, span_id: spanContext.spanId } : {};
}

export interface SpanOptions {
  kind?: SpanKind;
  attributes?: Attributes;
  /** Continue the trace carried in these headers instead of the active one. */
  carrier?: Record<string, string>;
}

export async function withSpan<T>(
  name: string,
  options: SpanOptions,
  work: () => Promise<T>,
): Promise<T> {
  const parent = options.carrier
    ? propagation.extract(ROOT_CONTEXT, options.carrier)
    : context.active();
  return trace
    .getTracer(SCOPE)
    .startActiveSpan(
      name,
      { kind: options.kind ?? SpanKind.INTERNAL, attributes: options.attributes },
      parent,
      async (span) => {
        try {
          return await work();
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          span.end();
        }
      },
    );
}

interface TracedJob {
  id?: string;
  name: string;
  data: unknown;
  timestamp: number;
  delay?: number;
}

let jobWait: Histogram | undefined;
let jobDuration: Histogram | undefined;

function jobHeaders(data: unknown): Record<string, string> {
  return (data as { headers?: Record<string, string> } | null | undefined)?.headers ?? {};
}

/** Wraps a BullMQ processor: one consumer span per attempt, plus wait and duration metrics. */
export async function withJobSpan<T>(
  queue: string,
  job: TracedJob,
  work: () => Promise<T>,
): Promise<T> {
  const meter = metrics.getMeter(SCOPE);
  jobWait ??= meter.createHistogram('messaging.job.wait', { unit: 's' });
  jobDuration ??= meter.createHistogram('messaging.job.duration', { unit: 's' });
  const started = Date.now();
  jobWait.record(Math.max(0, started - job.timestamp - (job.delay ?? 0)) / 1000, { queue });
  let outcome = 'completed';
  try {
    return await withSpan(
      `${queue} process`,
      {
        kind: SpanKind.CONSUMER,
        carrier: jobHeaders(job.data),
        attributes: {
          'messaging.system': 'bullmq',
          'messaging.destination.name': queue,
          'messaging.message.id': job.id ?? '',
          'messaging.operation.name': job.name,
        },
      },
      async () => {
        try {
          return await work();
        } catch (error) {
          captureError(error, 'job', { queue, jobId: job.id });
          throw error;
        }
      },
    );
  } catch (error) {
    outcome = 'failed';
    throw error;
  } finally {
    jobDuration.record((Date.now() - started) / 1000, { queue, outcome });
  }
}
