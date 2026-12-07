import { type Counter, metrics, SpanStatusCode, trace } from '@opentelemetry/api';
import { scrubContext, scrubText } from './redaction.js';

export type ErrorSource = 'http' | 'job' | 'worker-loop' | 'process';

/** An error as a tracker may receive it: already redacted. */
export interface ErrorReport {
  source: ErrorSource;
  name: string;
  message: string;
  stack?: string;
  context: Record<string, unknown>;
  traceId?: string;
}

/**
 * Provider-neutral error tracking port (plan §23.1). No tracker is chosen (D-026): without a
 * registered reporter, errors are counted and marked on the active span; call sites already log.
 */
export interface ErrorReporter {
  report(error: ErrorReport): void;
}

let reporter: ErrorReporter | undefined;
let errorCount: Counter | undefined;

export function setErrorReporter(next: ErrorReporter | undefined): void {
  reporter = next;
}

/** Records an unhandled or unexpected error. Never throws. */
export function captureError(
  error: unknown,
  source: ErrorSource,
  context: Record<string, unknown> = {},
): void {
  try {
    const cause = error instanceof Error ? error : new Error(String(error));
    const span = trace.getActiveSpan();
    const report: ErrorReport = {
      source,
      name: cause.name,
      message: scrubText(cause.message),
      stack: cause.stack ? scrubText(cause.stack) : undefined,
      context: scrubContext(context) as Record<string, unknown>,
      traceId: span?.spanContext().traceId,
    };
    span?.recordException({ name: report.name, message: report.message, stack: report.stack });
    span?.setStatus({ code: SpanStatusCode.ERROR });
    errorCount ??= metrics.getMeter('delivery-platform').createCounter('app.errors');
    errorCount.add(1, { source });
    reporter?.report(report);
  } catch {
    // Reporting must never turn one failure into two.
  }
}

/**
 * Observes crashes without changing them: the monitor event runs before Node's default handling
 * (which also covers unhandled rejections), and the process still exits as it did.
 */
export function monitorProcessErrors(): void {
  process.on('uncaughtExceptionMonitor', (error) => captureError(error, 'process'));
}
