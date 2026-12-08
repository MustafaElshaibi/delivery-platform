import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { IntegrationEventsConsumer } from '../../src/platform/messaging/integration-events.consumer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import {
  BullMqIntegrationEventPublisher,
  INTEGRATION_EVENT_PUBLISHER,
} from '../../src/platform/messaging/publisher.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { createIntegrationModule } from '../helpers/integration-module.js';
import { marketplace } from '../helpers/marketplace.js';

async function eventually(check: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for integration event state');
}

describe('Failed jobs (real API and PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
  });
  afterAll(async () => {
    await app.close();
  });

  it('restricts access, lists metadata, and permits one audited retry under concurrency', async () => {
    const [ops, finance, customer] = await Promise.all([
      world.staff('OPS_ADMIN'),
      world.staff('FINANCE'),
      world.customer(),
    ]);
    const row = await prisma.outboxMessage.create({
      data: {
        eventType: 'test.failed',
        aggregateType: 'test',
        aggregateId: 'failed-job-test',
        status: 'FAILED',
        attempts: 10,
        lastError: 'private provider error',
        payload: { token: 'private-token' },
      },
    });
    const url = `/api/v1/admin/failed-jobs/${row.id}`;
    await world.http().get(url).set(finance).expect(403);
    await world.http().get(url).set(customer.auth).expect(403);
    const detail = await world.http().get(url).set(ops).expect(200);
    expect(detail.body.data.attempts).toBe(10);
    expect(JSON.stringify(detail.body)).not.toContain('private');
    const list = await world
      .http()
      .get('/api/v1/admin/failed-jobs?eventType=test.failed')
      .set(ops)
      .expect(200);
    expect(list.body.data.items.some((item: { id: string }) => item.id === row.id)).toBe(true);
    const responses = await Promise.all([
      world.http().post(`${url}/retry`).set(ops).send({ reason: 'Provider recovered' }),
      world.http().post(`${url}/retry`).set(ops).send({ reason: 'Provider recovered' }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await prisma.outboxMessage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      'PENDING',
    );
    expect(
      await prisma.auditLog.count({
        where: { action: 'failed_job.retried', resourceId: row.id },
      }),
    ).toBe(1);
  });

  it('parks an exhausted BullMQ event and processes it once after an authorized retry', async () => {
    const workerModule: TestingModule = await createIntegrationModule();
    const worker = workerModule.get(IntegrationEventsConsumer);
    const publisher = workerModule.get<BullMqIntegrationEventPublisher>(
      INTEGRATION_EVENT_PUBLISHER,
    );
    const eventType = `test.failed_retry.${randomUUID()}`;
    let invocations = 0;
    let effects = 0;
    let recovered = false;
    let firstRecoveredAttemptFails = true;
    workerModule.get(EventHandlerRegistry).register({
      kind: 'transactional',
      consumer: 'failed-jobs-integration-test',
      eventType,
      async handle() {
        invocations += 1;
        // Exhaust two initial attempts, then exercise one transient post-retry failure.
        if (!recovered || firstRecoveredAttemptFails) {
          if (recovered) firstRecoveredAttemptFails = false;
          throw new Error('test handler unavailable');
        }
        effects += 1;
      },
    });
    const ops = await world.staff('OPS_ADMIN');
    const row = await prisma.outboxMessage.create({
      data: {
        eventType,
        aggregateType: 'test',
        aggregateId: randomUUID(),
        payload: {},
        status: 'DISPATCHED',
        dispatchedAt: new Date(),
      },
    });
    const event: IntegrationEventJob = {
      messageId: row.id,
      eventType,
      aggregateType: 'test',
      aggregateId: row.aggregateId,
      aggregateVersion: null,
      payload: {},
      headers: {},
      occurredAt: row.createdAt.toISOString(),
    };
    try {
      worker.onApplicationBootstrap();
      await publisher.queue.add(eventType, event, {
        jobId: row.id,
        attempts: 2,
        backoff: { type: 'fixed', delay: 25 },
        removeOnComplete: false,
        removeOnFail: false,
      });
      await eventually(
        async () =>
          (await prisma.outboxMessage.findUniqueOrThrow({ where: { id: row.id } })).status ===
          'FAILED',
      );
      expect(invocations).toBe(2);
      expect(await prisma.processedMessage.count({ where: { messageId: row.id } })).toBe(0);

      recovered = true;
      await world
        .http()
        .post(`/api/v1/admin/failed-jobs/${row.id}/retry`)
        .set(ops)
        .send({ reason: 'Handler dependency restored' })
        .expect(200);
      await eventually(
        async () =>
          (await prisma.outboxMessage.findUniqueOrThrow({ where: { id: row.id } })).processedAt !==
          null,
      );
      expect(invocations).toBe(4);
      expect(effects).toBe(1);
      expect(
        await prisma.processedMessage.count({
          where: { consumer: 'failed-jobs-integration-test', messageId: row.id },
        }),
      ).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: { action: 'failed_job.retried', resourceId: row.id },
        }),
      ).toBe(1);
    } finally {
      await worker.beforeApplicationShutdown();
      const job = await publisher.queue.getJob(row.id);
      if (job) await job.remove();
      await workerModule.close();
    }
  }, 30_000);
});
