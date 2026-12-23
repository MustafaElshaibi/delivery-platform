import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { parseEnv } from '../../src/config/env.js';
import { DISPATCH_QUEUE } from '../../src/modules/delivery/infrastructure/dispatch-jobs.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import {
  BullMqIntegrationEventPublisher,
  INTEGRATION_EVENT_PUBLISHER,
} from '../../src/platform/messaging/publisher.js';
import { redisOptionsFromUrl } from '../../src/platform/redis/redis-options.js';
import { WorkerModule } from '../../src/worker.module.js';
import { resetMessagingTables } from '../helpers/integration-module.js';

const env = parseEnv(process.env);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Worker shutdown (SIGTERM, deploys): the consumer lets the job in hand finish, so what a handler
 * uses (the realtime emitter's connection, the delayed-job queues) must outlive the consumer. A
 * connection closed with the consumer still working failed every remaining publish with
 * "Connection is closed": an unhandled rejection for the fire-and-forget socket events.
 */
describe('worker shutdown with a job in flight', () => {
  it('still publishes the socket event and schedules the delayed job', async () => {
    const userId = randomUUID();
    const sessionId = randomUUID();
    const deliveryId = randomUUID();
    const held = new Set<string>();
    const entered: string[] = [];
    let release = () => {};
    const released = new Promise<void>((done) => (release = done));

    // The real worker: the order modules shut down in is what is under test.
    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await moduleRef.get(PrismaService).$queryRaw`SELECT 1`;
    // Registered before init(), so ahead of the real handlers: it holds this test's jobs.
    const registry = moduleRef.get(EventHandlerRegistry);
    for (const eventType of ['identity.sessions_revoked', 'delivery.created']) {
      registry.register({
        kind: 'external',
        consumer: `test.gate.${eventType}`,
        eventType,
        handle: async (event: IntegrationEventJob) => {
          if (!held.has(event.messageId)) return;
          entered.push(event.messageId);
          await released;
        },
      });
    }

    await resetMessagingTables(moduleRef.get(PrismaService));

    // Pub/sub is shared by every Redis database: only this test's session id counts.
    const subscriber = new Redis(env.REDIS_URL);
    const published: string[] = [];
    subscriber.on('pmessage', (_pattern, _channel, message: string) => published.push(message));
    await subscriber.psubscribe(`${env.REALTIME_CHANNEL_PREFIX}-request#*`);
    const dispatches = new Queue(DISPATCH_QUEUE, {
      connection: redisOptionsFromUrl(env.REDIS_URL),
    });

    try {
      await moduleRef.init();
      const publisher = moduleRef.get<BullMqIntegrationEventPublisher>(INTEGRATION_EVENT_PUBLISHER);
      const events = [
        { eventType: 'identity.sessions_revoked', payload: { userId, sessionIds: [sessionId] } },
        {
          eventType: 'delivery.created',
          payload: { deliveryId, dispatchAt: new Date(Date.now() + 3600_000).toISOString() },
        },
      ];
      for (const event of events) {
        const messageId = randomUUID();
        held.add(messageId);
        await publisher.publish({
          ...event,
          messageId,
          aggregateType: 'probe',
          aggregateId: userId,
          aggregateVersion: null,
          headers: {},
          occurredAt: new Date().toISOString(),
        });
      }
      for (let i = 0; i < 100 && entered.length < events.length; i += 1) await pause(100);
      expect(entered).toHaveLength(events.length);

      const closing = moduleRef.close();
      await pause(300); // everything that does not wait for the consumer has closed by now
      release();
      await closing;
      await pause(200);

      expect(published.filter((message) => message.includes(sessionId))).not.toEqual([]);
      const scheduled = await dispatches.getJob(`dispatch-${deliveryId}`);
      expect(scheduled?.data).toEqual({ kind: 'start', deliveryId });
      await scheduled?.remove();
    } finally {
      release();
      await dispatches.close();
      await subscriber.quit();
    }
  });
});
