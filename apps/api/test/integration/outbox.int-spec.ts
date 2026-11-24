import type { TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import {
  OUTBOX_MAX_ATTEMPTS,
  OutboxRelayService,
} from '../../src/platform/messaging/outbox-relay.service.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import {
  BullMqIntegrationEventPublisher,
  INTEGRATION_EVENT_PUBLISHER,
  type IntegrationEventPublisher,
} from '../../src/platform/messaging/publisher.js';
import { createIntegrationModule, resetMessagingTables } from '../helpers/integration-module.js';

/** Records publishes; optionally fails. Used to test concurrency and failure handling. */
class RecordingPublisher implements IntegrationEventPublisher {
  readonly published: string[] = [];
  fail = false;
  async publish(job: IntegrationEventJob): Promise<void> {
    await new Promise((r) => setTimeout(r, 2)); // widen the race window
    if (this.fail) throw new Error('redis unavailable');
    this.published.push(job.messageId);
  }
}

async function appendEvents(prisma: PrismaService, writer: OutboxWriter, count: number) {
  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < count; i += 1) {
      await writer.append(tx, {
        eventType: 'test.happened',
        aggregateType: 'test',
        aggregateId: `agg-${i}`,
        payload: { i },
        headers: { requestId: 'req-1' },
      });
    }
  });
}

describe('Transactional outbox (PostgreSQL + Redis)', () => {
  describe('with the real BullMQ publisher', () => {
    let moduleRef: TestingModule;
    let prisma: PrismaService;
    let writer: OutboxWriter;
    let relay: OutboxRelayService;
    let publisher: BullMqIntegrationEventPublisher;

    beforeAll(async () => {
      moduleRef = await createIntegrationModule();
      prisma = moduleRef.get(PrismaService);
      writer = moduleRef.get(OutboxWriter);
      relay = moduleRef.get(OutboxRelayService);
      publisher = moduleRef.get(INTEGRATION_EVENT_PUBLISHER);
    });

    beforeEach(async () => {
      await resetMessagingTables(prisma);
      await publisher.queue.obliterate({ force: true });
    });

    afterAll(async () => {
      await moduleRef.close();
    });

    it('does not persist an event when the business transaction rolls back', async () => {
      await expect(
        prisma.$transaction(async (tx) => {
          await writer.append(tx, {
            eventType: 'test.rolled_back',
            aggregateType: 'test',
            aggregateId: 'x',
            payload: {},
          });
          throw new Error('business rule failed');
        }),
      ).rejects.toThrow('business rule failed');
      expect(await prisma.outboxMessage.count()).toBe(0);
    });

    it('publishes committed events to BullMQ exactly once and marks them dispatched', async () => {
      await appendEvents(prisma, writer, 3);

      expect(await relay.relayOnce()).toBe(3);
      expect(await relay.relayOnce()).toBe(0);

      const rows = await prisma.outboxMessage.findMany();
      expect(rows.every((r) => r.status === 'DISPATCHED' && r.dispatchedAt !== null)).toBe(true);

      const jobs = await publisher.queue.getJobs(['waiting', 'delayed', 'active']);
      expect(jobs).toHaveLength(3);
      for (const row of rows) {
        const job = await publisher.queue.getJob(row.id);
        expect(job?.data).toMatchObject({
          messageId: row.id,
          eventType: 'test.happened',
          headers: { requestId: 'req-1' },
        });
      }
    });

    it('re-publishing the same outbox row does not create a duplicate job', async () => {
      await appendEvents(prisma, writer, 1);
      await relay.relayOnce();
      const row = await prisma.outboxMessage.findFirstOrThrow();

      // Simulate a relay that crashed after enqueueing but before marking DISPATCHED.
      await prisma.outboxMessage.update({
        where: { id: row.id },
        data: { status: 'PENDING', dispatchedAt: null, lockedUntil: null },
      });
      expect(await relay.relayOnce()).toBe(1);

      const jobs = await publisher.queue.getJobs(['waiting', 'delayed', 'active']);
      expect(jobs).toHaveLength(1);
    });
  });

  describe('with a controllable publisher', () => {
    let moduleRef: TestingModule;
    let prisma: PrismaService;
    let writer: OutboxWriter;
    let publisher: RecordingPublisher;

    beforeAll(async () => {
      publisher = new RecordingPublisher();
      moduleRef = await createIntegrationModule({
        provide: INTEGRATION_EVENT_PUBLISHER,
        useValue: publisher,
      });
      prisma = moduleRef.get(PrismaService);
      writer = moduleRef.get(OutboxWriter);
    });

    beforeEach(async () => {
      await resetMessagingTables(prisma);
      publisher.published.length = 0;
      publisher.fail = false;
    });

    afterAll(async () => {
      await moduleRef.close();
    });

    it('concurrent relays never claim the same row (FOR UPDATE SKIP LOCKED)', async () => {
      await appendEvents(prisma, writer, 120);
      const relayA = moduleRef.get(OutboxRelayService);
      // A second, independent relay instance sharing the same database.
      const relayB = new OutboxRelayService(
        prisma,
        publisher,
        { ...(relayA as unknown as { env: object }).env, OUTBOX_BATCH_SIZE: 50 } as never,
        (relayA as unknown as { logger: never }).logger,
      );

      const drain = async (relay: OutboxRelayService) => {
        while ((await relay.relayOnce()) > 0) {
          /* keep draining */
        }
      };
      await Promise.all([drain(relayA), drain(relayB), drain(relayA)]);

      expect(publisher.published).toHaveLength(120);
      expect(new Set(publisher.published).size).toBe(120);
      expect(await prisma.outboxMessage.count({ where: { status: 'DISPATCHED' } })).toBe(120);
    });

    it('keeps the row pending with backoff when publishing fails, then parks it as FAILED', async () => {
      await appendEvents(prisma, writer, 1);
      const relay = moduleRef.get(OutboxRelayService);
      publisher.fail = true;

      expect(await relay.relayOnce()).toBe(1);
      const afterFirst = await prisma.outboxMessage.findFirstOrThrow();
      expect(afterFirst).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastError: 'redis unavailable',
      });
      // Backoff is computed on the DB clock, so ask the DB whether the row is due yet.
      const [due] = await prisma.$queryRaw<{ isDue: boolean }[]>`
        SELECT available_at <= now() AS "isDue" FROM outbox_messages WHERE id = ${afterFirst.id}::uuid`;
      expect(due?.isDue).toBe(false);
      expect(await relay.relayOnce()).toBe(0); // not yet due

      // Fast-forward: make it due with attempts at the limit.
      await prisma.outboxMessage.update({
        where: { id: afterFirst.id },
        // Generous margins: the relay compares against the DB clock, which may differ slightly
        // from the test host clock (Docker VM).
        data: { availableAt: new Date(Date.now() - 60_000), attempts: OUTBOX_MAX_ATTEMPTS - 1 },
      });
      await relay.relayOnce();
      const parked = await prisma.outboxMessage.findFirstOrThrow();
      expect(parked.status).toBe('FAILED');
      expect(parked.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
    });

    it('recovers rows whose lease expired after a relay crash', async () => {
      await appendEvents(prisma, writer, 1);
      // Simulate a crashed relay: claimed (lease set) but never finished.
      await prisma.outboxMessage.updateMany({
        data: { attempts: 1, lockedUntil: new Date(Date.now() + 60_000) },
      });
      const relay = moduleRef.get(OutboxRelayService);
      expect(await relay.relayOnce()).toBe(0); // lease still held

      await prisma.outboxMessage.updateMany({
        data: { lockedUntil: new Date(Date.now() - 60_000) },
      });
      expect(await relay.relayOnce()).toBe(1);
      expect(publisher.published).toHaveLength(1);
    });
  });
});
