import { register } from 'node:module';
import { context, metrics, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { ExpressInstrumentation, ExpressLayerType } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  MeterProvider,
  type MetricReader,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  BatchSpanProcessor,
  type SpanExporter,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import type { AppEnv } from '../../config/env.js';
import { parseOtlpHeaders } from './otlp-headers.js';
import { SanitizingSpanExporter } from './sanitizing-exporter.js';
import { onTelemetryShutdown } from './telemetry-lifecycle.js';

export type ServiceName = 'api' | 'worker';

/** Test seams: replace the OTLP exporters (in-memory in tests). */
export interface TelemetryOverrides {
  spanExporter?: SpanExporter;
  metricReader?: MetricReader;
}

export interface Telemetry {
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * Starts OpenTelemetry. MUST run before the application modules are imported: instrumentation
 * patches libraries as they load (ADR-0030). The entrypoints import this file only when
 * OTEL_ENABLED is true, so a disabled process loads no SDK and no loader hook.
 */
export function startTelemetry(
  env: AppEnv,
  service: ServiceName,
  overrides: TelemetryOverrides = {},
): Telemetry {
  // Stable HTTP and database attribute and metric names.
  process.env.OTEL_SEMCONV_STABILITY_OPT_IN ??= 'http,database';
  // ESM loader hook, limited to the libraries instrumented below: wrapping every module is
  // slower and can break ESM packages.
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url, {
    data: { include: ['http', 'node:http', 'https', 'node:https', 'express', 'pg', 'ioredis'] },
  });

  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/+$/, '');
  const headers = parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS);
  const resource = resourceFromAttributes({
    'service.name': `delivery-${service}`,
    'service.namespace': 'delivery-platform',
    'deployment.environment.name': env.NODE_ENV,
  });

  const tracerProvider = new TracerProvider({
    resource,
    // Ratio on the trace id, not the caller's sampled flag: clients are untrusted.
    sampler: new TraceIdRatioBasedSampler(env.OTEL_TRACES_SAMPLE_RATIO),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new SanitizingSpanExporter(
          overrides.spanExporter ?? new OTLPTraceExporter({ url: `${base}/v1/traces`, headers }),
        ),
      }),
    ],
  });
  const meterProvider = new MeterProvider({
    resource,
    readers: [
      overrides.metricReader ??
        new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter({ url: `${base}/v1/metrics`, headers }),
          exportIntervalMillis: env.OTEL_METRIC_EXPORT_INTERVAL_MS,
          exportTimeoutMillis: Math.min(env.OTEL_METRIC_EXPORT_INTERVAL_MS, 10_000),
        }),
    ],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(tracerProvider);
  metrics.setGlobalMeterProvider(meterProvider);

  registerInstrumentations({
    tracerProvider,
    meterProvider,
    instrumentations: [
      new HttpInstrumentation({
        // Container health checks and Socket.IO long polling would drown real requests.
        ignoreIncomingRequestHook: (request) =>
          /\/health\/|^\/api\/v1\/socket\//.test(request.url ?? ''),
        requireParentforOutgoingSpans: true,
      }),
      // Middleware spans add noise; the request handler span and http.route are enough.
      new ExpressInstrumentation({
        ignoreLayersType: [ExpressLayerType.MIDDLEWARE, ExpressLayerType.ROUTER],
      }),
      // Parameter values are never recorded; polling queries (no parent) are not traced.
      new PgInstrumentation({ requireParentSpan: true, enhancedDatabaseReporting: false }),
      // Command name only: arguments carry job payloads, codes and keys with identifiers.
      new IORedisInstrumentation({
        requireParentSpan: true,
        dbStatementSerializer: (command) => command,
      }),
    ],
  });

  let stopped = false;
  const telemetry: Telemetry = {
    async forceFlush() {
      await Promise.all([tracerProvider.forceFlush(), meterProvider.forceFlush()]);
    },
    async shutdown() {
      if (stopped) return;
      stopped = true;
      // An unreachable collector must never hold up a deployment.
      await Promise.race([
        Promise.allSettled([tracerProvider.shutdown(), meterProvider.shutdown()]),
        new Promise((resolve) => setTimeout(resolve, 5000).unref()),
      ]);
    },
  };
  onTelemetryShutdown(() => telemetry.shutdown());
  return telemetry;
}
