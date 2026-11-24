import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { ApiError } from '../../src/platform/http/api-error.js';
import { IdempotencyService } from '../../src/platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../src/platform/idempotency/request-hash.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { createIntegrationModule, resetMessagingTables } from '../helpers/integration-module.js';

describe('Platform data guarantees (PostgreSQL)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;

  beforeAll(async () => {
    moduleRef = await createIntegrationModule();
    prisma = moduleRef.get(PrismaService);
  });

  beforeEach(async () => {
    await resetMessagingTables(prisma);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  describe('audit log', () => {
    it('is append-only: UPDATE, DELETE and TRUNCATE are rejected by the database', async () => {
      const resourceId = randomUUID();
      await moduleRef.get(AuditLogService).record({
        actorType: 'SYSTEM',
        action: 'test.audited',
        resourceType: 'test',
        resourceId,
        metadata: { reason: 'integration test' },
      });
      const row = await prisma.auditLog.findFirstOrThrow({ where: { resourceId } });

      await expect(
        prisma.auditLog.update({ where: { id: row.id }, data: { action: 'tampered' } }),
      ).rejects.toThrow(/append-only/);
      await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(
        /append-only/,
      );
      await expect(prisma.$executeRawUnsafe('TRUNCATE audit_logs')).rejects.toThrow(/append-only/);
      expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).action).toBe(
        'test.audited',
      );
    });

    it('allows deletion only inside an explicit retention-purge transaction', async () => {
      const resourceId = randomUUID();
      await moduleRef
        .get(AuditLogService)
        .record({ actorType: 'SYSTEM', action: 'test.purge', resourceType: 'test', resourceId });

      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL app.audit_retention_purge = 'on'");
        await tx.auditLog.deleteMany({ where: { resourceId } });
      });
      expect(await prisma.auditLog.count({ where: { resourceId } })).toBe(0);
    });
  });

  describe('idempotency', () => {
    const base = () => ({
      scope: `user:${randomUUID()}`,
      operation: 'POST /api/v1/orders',
      key: `key-${randomUUID()}`,
      requestHash: hashRequest({ cartId: 'c1' }),
    });

    it('replays the stored response for the same key and body', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      const first = await service.begin(request);
      expect(first.kind).toBe('started');
      if (first.kind !== 'started') return;
      await service.complete(first.recordId, 201, { orderId: 'o-1' });

      await expect(service.begin(request)).resolves.toEqual({
        kind: 'replay',
        status: 201,
        body: { orderId: 'o-1' },
      });
    });

    it('rejects reuse of a key with a different body (422)', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      await service.begin(request);
      const error = await service
        .begin({ ...request, requestHash: hashRequest({ cartId: 'other' }) })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).getStatus()).toBe(422);
      expect((error as ApiError).code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('rejects a concurrent duplicate while the first request is in progress (409)', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => service.begin(request)),
      );
      const started = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(started).toHaveLength(1);
      expect(rejected).toHaveLength(7);
      for (const r of rejected) {
        expect(((r as PromiseRejectedResult).reason as ApiError).code).toBe(
          'IDEMPOTENCY_IN_PROGRESS',
        );
      }
    });

    it('allows a retry after the failed attempt released the key', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      const first = await service.begin(request);
      if (first.kind !== 'started') throw new Error('expected started');
      await service.release(first.recordId);
      expect((await service.begin(request)).kind).toBe('started');
    });

    it('scopes keys per principal', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      await service.begin(request);
      expect((await service.begin({ ...request, scope: `user:${randomUUID()}` })).kind).toBe(
        'started',
      );
    });

    it('rejects malformed keys', async () => {
      await expect(
        moduleRef.get(IdempotencyService).begin({ ...base(), key: 'short' }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });
  });

  describe('consumer idempotency', () => {
    const event = (): IntegrationEventJob => ({
      messageId: randomUUID(),
      eventType: 'test.consumed',
      aggregateType: 'test',
      aggregateId: 'a',
      payload: {},
      headers: {},
      occurredAt: new Date().toISOString(),
    });

    it('runs each handler at most once per message, even on redelivery', async () => {
      const registry = new EventHandlerRegistry();
      const processed = moduleRef.get(ProcessedMessages);
      let calls = 0;
      registry.register({
        consumer: 'test.counter',
        eventType: 'test.consumed',
        handle: async () => {
          calls += 1;
        },
      });
      const message = event();
      expect(await dispatchIntegrationEvent(message, registry, processed)).toBe(1);
      expect(await dispatchIntegrationEvent(message, registry, processed)).toBe(0);
      expect(calls).toBe(1);
    });

    it('does not mark the message processed when the handler fails (so it is retried)', async () => {
      const registry = new EventHandlerRegistry();
      const processed = moduleRef.get(ProcessedMessages);
      let shouldFail = true;
      registry.register({
        consumer: 'test.flaky',
        eventType: 'test.consumed',
        handle: async () => {
          if (shouldFail) throw new Error('provider timeout');
        },
      });
      const message = event();
      await expect(dispatchIntegrationEvent(message, registry, processed)).rejects.toThrow(
        'provider timeout',
      );
      shouldFail = false;
      expect(await dispatchIntegrationEvent(message, registry, processed)).toBe(1);
    });

    it('rejects duplicate consumer registration', () => {
      const registry = new EventHandlerRegistry();
      const handler = { consumer: 'c', eventType: 'e', handle: async () => undefined };
      registry.register(handler);
      expect(() => registry.register(handler)).toThrow(/Duplicate consumer/);
    });
  });
});
