import type { TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { IntegrationEventsConsumer } from '../../src/platform/messaging/integration-events.consumer.js';
import {
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_REDISPATCHES,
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

/** Records publishes; can fail or block until released. */
class ControllablePublisher implements IntegrationEventPublisher {
  readonly published: string[] = [];
  fail = false;
  gate: Promise<void> | undefined;
  async publish(job: IntegrationEventJob): Promise<void> {
    await new Promise((r) => setTimeout(r, 2)); // widen the race window
    if (this.gate) await this.gate;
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
        aggregateVersion: BigInt(i + 1),
        payload: { i },
        headers: { requestId: 'req-1' },
      });
    }
  });
}

/** Time travel on the DB clock: makes timestamps look `seconds` older. */
async function ageColumn(prisma: PrismaService, column: string, seconds: number): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE outbox_messages SET ${column} = now() - make_interval(secs => ${seconds})`,
  );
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

    it('publishes committed events to BullMQ and marks them dispatched', async () => {
      await appendEvents(prisma, writer, 3);

      expect(await relay.relayOnce()).toBe(3);
      expect(await relay.relayOnce()).toBe(0);

      const rows = await prisma.outboxMessage.findMany();
      expect(rows.every((r) => r.status === 'DISPATCHED' && r.leaseToken === null)).toBe(true);
      for (const row of rows) {
        const job = await publisher.queue.getJob(row.id);
        expect(job?.data).toMatchObject({
          messageId: row.id,
          eventType: 'test.happened',
          aggregateVersion: row.aggregateVersion?.toString(),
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
      expect(await publisher.queue.getJobs(['waiting', 'delayed', 'active'])).toHaveLength(1);
    });

    it('re-dispatches an event whose job was lost (e.g. Redis data loss), then parks it', async () => {
      await appendEvents(prisma, writer, 1);
      await relay.relayOnce();
      await publisher.queue.obliterate({ force: true }); // the job is gone; row says DISPATCHED
      await ageColumn(prisma, 'dispatched_at', 3600);

      expect(await relay.sweepUnconfirmed()).toBe(1);
      expect(await relay.relayOnce()).toBe(1);
      expect(await publisher.queue.getJobs(['waiting', 'delayed', 'active'])).toHaveLength(1);

      // Never confirmed again and again → parked for manual review instead of looping forever.
      await prisma.outboxMessage.updateMany({ data: { redispatchCount: OUTBOX_MAX_REDISPATCHES } });
      await ageColumn(prisma, 'dispatched_at', 3600);
      expect(await relay.sweepUnconfirmed()).toBe(0);
      expect((await prisma.outboxMessage.findFirstOrThrow()).status).toBe('FAILED');
    });

    it('a consumer confirmation prevents re-dispatch', async () => {
      await appendEvents(prisma, writer, 1);
      await relay.relayOnce();
      const row = await prisma.outboxMessage.findFirstOrThrow();
      const job = await publisher.queue.getJob(row.id);
      await moduleRef.get(IntegrationEventsConsumer).process(job!.data);

      await ageColumn(prisma, 'dispatched_at', 3600);
      expect(await relay.sweepUnconfirmed()).toBe(0);
      expect((await prisma.outboxMessage.findFirstOrThrow()).processedAt).not.toBeNull();
    });
  });

  describe('with a controllable publisher', () => {
    let moduleRef: TestingModule;
    let prisma: PrismaService;
    let writer: OutboxWriter;
    let publisher: ControllablePublisher;

    beforeAll(async () => {
      publisher = new ControllablePublisher();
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
      publisher.gate = undefined;
    });

    afterAll(async () => {
      await moduleRef.close();
    });

    function secondRelay(): OutboxRelayService {
      const relayA = moduleRef.get(OutboxRelayService) as unknown as {
        env: object;
        logger: never;
      };
      return new OutboxRelayService(
        prisma,
        publisher,
        { ...relayA.env, OUTBOX_BATCH_SIZE: 50 } as never,
        relayA.logger,
      );
    }

    it('concurrent relays never claim the same row (FOR UPDATE SKIP LOCKED)', async () => {
      await appendEvents(prisma, writer, 120);
      const relayA = moduleRef.get(OutboxRelayService);
      const relayB = secondRelay();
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

    it('a stale relay whose lease expired cannot overwrite the new owner (fencing token)', async () => {
      await appendEvents(prisma, writer, 1);
      let release: () => void = () => undefined;
      publisher.gate = new Promise<void>((r) => (release = r));
      publisher.fail = true;

      const relayA = moduleRef.get(OutboxRelayService);
      const stale = relayA.relayOnce(); // claims, then blocks inside publish
      await new Promise((r) => setTimeout(r, 100));

      // Lease expires; relay B takes over and succeeds.
      await prisma.outboxMessage.updateMany({ data: { lockedUntil: new Date(0) } });
      publisher.gate = undefined;
      publisher.fail = false;
      expect(await secondRelay().relayOnce()).toBe(1);

      // Relay A's publish now fails; its failure must not reset B's outcome.
      publisher.fail = true;
      release();
      await stale;
      const row = await prisma.outboxMessage.findFirstOrThrow();
      expect(row.status).toBe('DISPATCHED');
      expect(row.lastError).toBeNull();
    });

    it('keeps the row pending with DB-clock backoff when publishing fails, then parks it', async () => {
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
      const [due] = await prisma.$queryRaw<{ isDue: boolean }[]>`
        SELECT available_at <= now() AS "isDue" FROM outbox_messages WHERE id = ${afterFirst.id}::uuid`;
      expect(due?.isDue).toBe(false);
      expect(await relay.relayOnce()).toBe(0); // not yet due

      await prisma.outboxMessage.update({
        where: { id: afterFirst.id },
        data: { attempts: OUTBOX_MAX_ATTEMPTS - 1 },
      });
      await ageColumn(prisma, 'available_at', 60);
      await relay.relayOnce();
      const parked = await prisma.outboxMessage.findFirstOrThrow();
      expect(parked.status).toBe('FAILED');
      expect(parked.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
    });

    it('recovers rows whose lease expired after a relay crash', async () => {
      await appendEvents(prisma, writer, 1);
      await prisma.$executeRawUnsafe(
        "UPDATE outbox_messages SET attempts = 1, locked_until = now() + interval '60 seconds', lease_token = gen_random_uuid()",
      );
      const relay = moduleRef.get(OutboxRelayService);
      expect(await relay.relayOnce()).toBe(0); // lease still held

      await ageColumn(prisma, 'locked_until', 60);
      expect(await relay.relayOnce()).toBe(1);
      expect(publisher.published).toHaveLength(1);
    });
  });
});
