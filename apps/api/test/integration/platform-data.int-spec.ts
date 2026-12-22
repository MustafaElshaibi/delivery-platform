import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { ApiError } from '../../src/platform/http/api-error.js';
import { IdempotencyService } from '../../src/platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../src/platform/idempotency/request-hash.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { createIntegrationModule, resetMessagingTables } from '../helpers/integration-module.js';

describe('Platform data guarantees (PostgreSQL, runtime role)', () => {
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
    async function recordOne() {
      const resourceId = randomUUID();
      await moduleRef.get(AuditLogService).record({
        actorType: 'SYSTEM',
        action: 'test.audited',
        resourceType: 'test',
        resourceId,
      });
      return prisma.auditLog.findFirstOrThrow({ where: { resourceId } });
    }

    it('the runtime role cannot update, delete, truncate or disable the protection', async () => {
      const row = await recordOne();
      const denied = /permission denied|must be owner|append-only/;
      await expect(
        prisma.auditLog.update({ where: { id: row.id }, data: { action: 'tampered' } }),
      ).rejects.toThrow(denied);
      await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(denied);
      await expect(prisma.$executeRawUnsafe('TRUNCATE audit_logs')).rejects.toThrow(denied);
      await expect(
        prisma.$executeRawUnsafe('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only'),
      ).rejects.toThrow(denied);
      // Setting the purge flag manually is useless without DELETE privilege.
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL app.audit_purge_in_progress = 'on'");
          await tx.auditLog.deleteMany({ where: { id: row.id } });
        }),
      ).rejects.toThrow(denied);
      expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).action).toBe(
        'test.audited',
      );
    });

    it('stamps occurred_at with database time (no back-dating)', async () => {
      await prisma.auditLog.create({
        data: {
          actorType: 'SYSTEM',
          action: 'test.backdate',
          resourceType: 'test',
          resourceId: 'backdate',
          occurredAt: new Date('2000-01-01T00:00:00Z'),
        },
      });
      const row = await prisma.auditLog.findFirstOrThrow({ where: { resourceId: 'backdate' } });
      expect(row.occurredAt.getUTCFullYear()).toBeGreaterThan(2020);
    });

    it('the audit purge function enforces the retention floor', async () => {
      await expect(
        prisma.$queryRaw`SELECT purge_audit_log_batch(now() - interval '30 days', 10)`,
      ).rejects.toThrow(/retention floor/);
      const [result] = await prisma.$queryRaw<{ deleted: bigint }[]>`
        SELECT purge_audit_log_batch(now() - interval '400 days', 10) AS deleted`;
      expect(result?.deleted).toBeGreaterThanOrEqual(0n);
    });
  });

  describe('idempotency', () => {
    const base = () => ({
      scope: `user:${randomUUID()}`,
      operation: `POST /api/v1/orders`,
      key: `key-${randomUUID()}`,
      requestHash: hashRequest({ cartId: 'c1' }),
    });

    async function outboxRowsFor(aggregateId: string) {
      return prisma.outboxMessage.count({ where: { aggregateId } });
    }

    it('execute() commits the business change once and replays the stored result', async () => {
      const service = moduleRef.get(IdempotencyService);
      const writer = moduleRef.get(OutboxWriter);
      const request = base();
      const aggregateId = randomUUID();
      const work = async (tx: Parameters<Parameters<typeof service.execute>[1]>[0]) => {
        await writer.append(tx, {
          eventType: 'order.created',
          aggregateType: 'order',
          aggregateId,
          payload: {},
        });
        return { status: 201, body: { orderId: aggregateId } };
      };

      const first = await service.execute(request, work);
      const second = await service.execute(request, work);
      expect(first).toMatchObject({ status: 201, replayed: false });
      expect(second).toEqual({ status: 201, body: { orderId: aggregateId }, replayed: true });
      expect(await outboxRowsFor(aggregateId)).toBe(1);
    });

    it('a failed business transaction leaves no record, so the client can retry', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      await expect(
        service.execute(request, async () => {
          throw new Error('stock changed');
        }),
      ).rejects.toThrow('stock changed');
      expect(await prisma.idempotencyRecord.count()).toBe(0);
    });

    it('a stale owner whose lease was taken over cannot commit (business change rolls back)', async () => {
      const service = moduleRef.get(IdempotencyService);
      const writer = moduleRef.get(OutboxWriter);
      const request = base();
      const stale = await service.begin(request);
      if (stale.kind !== 'started') throw new Error('expected started');

      await prisma.idempotencyRecord.updateMany({ data: { lockedUntil: new Date(0) } });
      const takeover = await service.begin(request);
      expect(takeover.kind).toBe('started');

      const aggregateId = randomUUID();
      await expect(
        prisma.$transaction(async (tx) => {
          await writer.append(tx, {
            eventType: 'order.created',
            aggregateType: 'order',
            aggregateId,
            payload: {},
          });
          await service.complete(stale.recordId, stale.leaseToken, 201, {}, tx);
        }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_IN_PROGRESS' });
      expect(await outboxRowsFor(aggregateId)).toBe(0);
    });

    it('rejects reuse of a key with a different body (422)', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      await service.begin(request);
      const error = await service
        .begin({ ...request, requestHash: hashRequest({ cartId: 'other' }) })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('allows exactly one of many concurrent requests with the same key', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => service.begin(request)),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((x) => x.status === 'rejected')) {
        expect(((r as PromiseRejectedResult).reason as ApiError).code).toBe(
          'IDEMPOTENCY_IN_PROGRESS',
        );
      }
    });

    it('scopes keys per principal and rejects malformed keys', async () => {
      const service = moduleRef.get(IdempotencyService);
      const request = base();
      await service.begin(request);
      expect((await service.begin({ ...request, scope: `user:${randomUUID()}` })).kind).toBe(
        'started',
      );
      await expect(service.begin({ ...base(), key: 'short' })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    });
  });

  describe('consumer idempotency', () => {
    const event = (): IntegrationEventJob => ({
      messageId: randomUUID(),
      eventType: 'test.consumed',
      aggregateType: 'test',
      aggregateId: 'a',
      aggregateVersion: '1',
      payload: {},
      headers: {},
      occurredAt: new Date().toISOString(),
    });

    it('transactional handlers commit their effects once per message, even on redelivery', async () => {
      const registry = new EventHandlerRegistry();
      const processed = moduleRef.get(ProcessedMessages);
      let calls = 0;
      registry.register({
        kind: 'transactional',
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

    it('a failing transactional handler is not marked processed and runs again on retry', async () => {
      const registry = new EventHandlerRegistry();
      const processed = moduleRef.get(ProcessedMessages);
      let shouldFail = true;
      registry.register({
        kind: 'transactional',
        consumer: 'test.flaky',
        eventType: 'test.consumed',
        handle: async () => {
          if (shouldFail) throw new Error('constraint violated');
        },
      });
      const message = event();
      await expect(dispatchIntegrationEvent(message, registry, processed)).rejects.toThrow();
      shouldFail = false;
      expect(await dispatchIntegrationEvent(message, registry, processed)).toBe(1);
    });

    it('external handlers run on every delivery (they must be idempotent themselves)', async () => {
      const registry = new EventHandlerRegistry();
      let sends = 0;
      registry.register({
        kind: 'external',
        consumer: 'test.sms',
        eventType: 'test.consumed',
        handle: async () => {
          sends += 1;
        },
      });
      const message = event();
      await dispatchIntegrationEvent(message, registry, moduleRef.get(ProcessedMessages));
      await dispatchIntegrationEvent(message, registry, moduleRef.get(ProcessedMessages));
      expect(sends).toBe(2); // at-least-once: documented, not hidden
    });
  });
});
