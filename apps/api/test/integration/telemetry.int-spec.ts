import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { SpanKind } from '@opentelemetry/api';
import type { TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { WorkerMetrics } from '../../src/platform/observability/worker-metrics.js';
import { createIntegrationModule, resetMessagingTables } from '../helpers/integration-module.js';

const run = promisify(execFile);
const apiRoot = resolve(import.meta.dirname, '../..');

interface ProbeSpan {
  name: string;
  kind: SpanKind;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  attributes: Record<string, unknown>;
  events: unknown[];
}

interface Probe {
  status: number;
  failure: { status: number; body: { meta: Record<string, string> } };
  messageId: string;
  requestId: string;
  spans: ProbeSpan[];
  metricNames: string[];
}

function descendsFrom(span: ProbeSpan, ancestor: ProbeSpan, all: ProbeSpan[]): boolean {
  let current: ProbeSpan | undefined = span;
  while (current?.parentSpanId) {
    if (current.parentSpanId === ancestor.spanId) return true;
    const parentId: string = current.parentSpanId;
    current = all.find((candidate) => candidate.spanId === parentId);
  }
  return false;
}

describe('telemetry (T-OPS-001)', () => {
  let probe: Probe;
  let logs: string;

  // Compiles the app and runs it in a real Node process: Jest bypasses the loader hooks.
  beforeAll(async () => {
    const dist = resolve(apiRoot, 'test-results/otel-dist');
    const output = resolve(apiRoot, 'test-results/otel-probe.json');
    const tsc = resolve(apiRoot, 'node_modules/typescript/bin/tsc');
    // The probe's relay publishes every pending row: start from an empty outbox.
    const database = await createIntegrationModule();
    await resetMessagingTables(database.get(PrismaService));
    await database.close();
    await run(process.execPath, [tsc, '-p', 'tsconfig.build.json', '--outDir', dist], {
      cwd: apiRoot,
    });
    const result = await run(
      process.execPath,
      [resolve(apiRoot, 'test/fixtures/otel-probe.mjs'), dist, output],
      {
        cwd: apiRoot,
        env: {
          ...process.env,
          NODE_OPTIONS: '',
          OTEL_ENABLED: 'true',
          // Never contacted: the probe replaces both exporters.
          OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
          LOG_LEVEL: 'info',
        },
        maxBuffer: 20 * 1024 * 1024,
        timeout: 90_000,
      },
    );
    logs = result.stdout;
    probe = JSON.parse(await readFile(output, 'utf8')) as Probe;
  }, 240_000);

  const only = (predicate: (span: ProbeSpan) => boolean): ProbeSpan => {
    const found = probe.spans.find(predicate);
    expect(found).toBeDefined();
    return found as ProbeSpan;
  };

  it('links an HTTP request to its database queries', () => {
    expect(probe.status).toBe(404);
    const server = only((s) => s.attributes['app.request_id'] === probe.requestId);
    expect(server.name).toBe('GET /api/v1/products/:productId');
    expect(server.attributes['app.request_id']).toBe(probe.requestId);
    const queries = probe.spans.filter(
      (s) => s.traceId === server.traceId && s.attributes['db.system.name'] === 'postgresql',
    );
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(descendsFrom(query, server, probe.spans)).toBe(true);
    }
  });

  it('continues the trace through the outbox relay into the job and its queries', () => {
    const write = only((s) => s.name === 'probe write');
    const ofEvent = (s: ProbeSpan) => s.attributes['messaging.message.id'] === probe.messageId;
    const publish = only((s) => s.name === 'outbox publish' && ofEvent(s));
    const job = only((s) => s.name === 'integration-events process' && ofEvent(s));
    expect(publish.parentSpanId).toBe(write.spanId);
    expect(job.parentSpanId).toBe(publish.spanId);
    expect(job.kind).toBe(SpanKind.CONSUMER);
    only((s) => s.parentSpanId === job.spanId && s.attributes['db.system.name'] === 'postgresql');
  });

  it('correlates an unexpected error in the log and span, not in the response', () => {
    expect(probe.failure.status).toBe(500);
    const { requestId } = probe.failure.body.meta;
    expect(Object.keys(probe.failure.body.meta)).toEqual(['requestId']);
    const server = only((s) => s.attributes['app.request_id'] === requestId);
    const line = logs.split('\n').find((entry) => entry.includes('Unhandled error'));
    expect(JSON.parse(line ?? '{}')).toMatchObject({ requestId, trace_id: server.traceId });
    const exceptions = probe.spans.filter(
      (s) => s.traceId === server.traceId && s.events.length > 0,
    );
    expect(JSON.stringify(exceptions.map((s) => s.events))).toContain('failed for [REDACTED]');
    expect(probe.metricNames).toContain('app.errors');
  });

  it('records the request, pool, queue and outbox metrics', () => {
    expect(probe.metricNames).toEqual(
      expect.arrayContaining([
        'http.server.request.duration',
        'db.client.connection.count',
        'messaging.queue.depth',
        'messaging.queue.oldest_waiting_age',
        'messaging.job.duration',
        'outbox.messages',
        'outbox.oldest_age',
      ]),
    );
  });

  it('keeps query values out of spans and correlates logs by request and trace id', () => {
    expect(JSON.stringify(probe.spans)).not.toContain('771234567');
    const server = only((s) => s.attributes['app.request_id'] === probe.requestId);
    const completed = logs
      .split('\n')
      .filter((line) => line.includes('request completed'))
      .map((line) => JSON.parse(line) as { trace_id?: string; req?: { id?: string } });
    expect(completed.find((line) => line.req?.id === probe.requestId)?.trace_id).toBe(
      server.traceId,
    );
  });
});

describe('outbox metrics (T-OPS-001)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;

  beforeAll(async () => {
    moduleRef = await createIntegrationModule();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    await resetMessagingTables(prisma);
    await moduleRef.close();
  });

  it('counts pending, unconfirmed and parked rows with the age of the oldest', async () => {
    await resetMessagingTables(prisma);
    const metrics = new WorkerMetrics(prisma, {} as never, [], { setContext: () => {} } as never);
    const empty = await metrics.outboxStats();
    expect(empty.map((row) => row.count)).toEqual([0, 0, 0]);

    const row = { eventType: 'telemetry.stats', aggregateType: 'probe', aggregateId: 'x' };
    const old = new Date(Date.now() - 3600_000);
    await prisma.outboxMessage.createMany({
      data: [
        { ...row, payload: {}, createdAt: old },
        { ...row, payload: {} },
        { ...row, payload: {}, status: 'FAILED' },
        { ...row, payload: {}, status: 'DISPATCHED', dispatchedAt: new Date() },
        { ...row, payload: {}, status: 'DISPATCHED', processedAt: new Date() },
      ],
    });
    const stats = Object.fromEntries((await metrics.outboxStats()).map((s) => [s.state, s]));
    expect(stats.pending?.count).toBe(2);
    expect(stats.unconfirmed?.count).toBe(1);
    expect(stats.parked?.count).toBe(1);
    expect(stats.pending?.oldestAge).toBeGreaterThan(3500);
  });
});
