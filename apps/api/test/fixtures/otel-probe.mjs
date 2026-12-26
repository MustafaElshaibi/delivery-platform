/**
 * Runs the COMPILED API and worker in one real Node process with telemetry on and in-memory
 * exporters, then writes what was recorded to a JSON file (test/integration/telemetry.int-spec.ts).
 * A separate process because Jest's module registry bypasses the loader hooks that
 * instrumentation depends on.
 *
 * Usage: node otel-probe.mjs <compiled dist directory> <output file>
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [distDir, outputFile] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(resolve(distDir, file)).href);

const { parseEnv } = await load('config/env.js');
const env = parseEnv(process.env);
const { startTelemetry } = await load('platform/observability/start-telemetry.js');
const { InMemorySpanExporter } = await import('@opentelemetry/sdk-trace');
const { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } =
  await import('@opentelemetry/sdk-metrics');

const spans = new InMemorySpanExporter();
const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const telemetry = startTelemetry(env, 'api', {
  spanExporter: spans,
  metricReader: new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: 600_000,
  }),
});

// Application modules only after telemetry, as in main.ts.
await import('reflect-metadata');
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await load('app.module.js');
const { WorkerModule } = await load('worker.module.js');
const { Controller, Get, Module } = await import('@nestjs/common');
const { Public } = await load('platform/http/public.decorator.js');
const { configureApp } = await load('platform/http/configure-app.js');
const { PrismaService } = await load('platform/database/prisma.service.js');
const { OutboxWriter } = await load('platform/messaging/outbox.writer.js');
const { withSpan } = await load('platform/observability/tracing.js');

// A route that fails unexpectedly, added outside AppModule (decorators applied by hand).
class Boom {
  boom() {
    throw new Error('failed for +967771234567');
  }
}
Get()(Boom.prototype, 'boom', Object.getOwnPropertyDescriptor(Boom.prototype, 'boom'));
Controller('probe-boom')(Boom);
Public()(Boom);
class ProbeModule {}
Module({ imports: [AppModule], controllers: [Boom] })(ProbeModule);

const api = await NestFactory.create(ProbeModule, { abortOnError: false });
configureApp(api, env);
await api.listen(0, '127.0.0.1');
const worker = await NestFactory.createApplicationContext(WorkerModule, { abortOnError: false });

const requestId = '0198f1c2-0000-7000-8000-00000000c0de';
const response = await fetch(
  `${await api.getUrl()}/api/v1/products/${requestId}?phone=%2B967771234567`,
  {
    headers: { 'x-request-id': requestId },
  },
);
await response.text();
const failed = await fetch(`${await api.getUrl()}/api/v1/probe-boom`);
const failure = { status: failed.status, body: await failed.json() };

// An event written inside a traced operation: relay → queue → consumer continue its trace.
const prisma = worker.get(PrismaService);
const writer = worker.get(OutboxWriter);
const messageId = await withSpan('probe write', {}, () =>
  prisma.$transaction((tx) =>
    writer.append(tx, {
      eventType: 'telemetry.probe',
      aggregateType: 'probe',
      aggregateId: requestId,
      payload: {},
    }),
  ),
);
for (let attempt = 0; attempt < 200; attempt += 1) {
  // The span ends just after the job's own commit, so a processed row alone is too early.
  const recorded = spans
    .getFinishedSpans()
    .some(
      (span) =>
        span.name === 'integration-events process' &&
        span.attributes['messaging.message.id'] === messageId,
    );
  if (recorded) break;
  await new Promise((done) => setTimeout(done, 100));
}

await telemetry.forceFlush();
const recorded = spans.getFinishedSpans().map((span) => ({
  name: span.name,
  kind: span.kind,
  traceId: span.spanContext().traceId,
  spanId: span.spanContext().spanId,
  parentSpanId: span.parentSpanContext?.spanId,
  attributes: span.attributes,
  events: span.events.map((event) => event.attributes),
}));
const metricNames = metricExporter
  .getMetrics()
  .flatMap((resourceMetrics) => resourceMetrics.scopeMetrics)
  .flatMap((scope) => scope.metrics)
  .map((metric) => metric.descriptor.name);
writeFileSync(
  outputFile,
  JSON.stringify({
    status: response.status,
    failure,
    messageId,
    requestId,
    spans: recorded,
    metricNames,
  }),
);

await prisma.outboxMessage.deleteMany({ where: { id: messageId } });
await api.close();
await worker.close();
process.exit(0);
