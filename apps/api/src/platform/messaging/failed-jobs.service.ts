import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { AuditLogService } from '../audit/audit-log.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { ApiError } from '../http/api-error.js';
import { redisOptionsFromUrl } from '../redis/redis-options.js';
import { StaffWorkRegistry } from '../staff-work/staff-work.registry.js';
import { INTEGRATION_EVENTS_QUEUE, type IntegrationEventJob } from './outbox.types.js';

/** Only known, fixed failure summaries may leave the API. */
export function safeFailureSummary(error: string | null): string | null {
  if (error === null) return null;
  if (error === 'Integration event exhausted retries') return error;
  if (error === 'Not confirmed by consumer after maximum re-dispatches') return error;
  return 'Publish failed (details withheld)';
}

/** Only metadata is returned. Provider errors and job payloads can contain private data. */
@Injectable()
export class FailedJobsService implements OnModuleInit, OnApplicationShutdown {
  private queue: Queue<IntegrationEventJob> | undefined;
  private shuttingDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly staffWork: StaffWorkRegistry,
  ) {}

  onModuleInit(): void {
    this.staffWork.register({
      key: 'FAILED_JOBS',
      permission: 'operations.failed_jobs',
      count: async () => ({
        count: await this.prisma.outboxMessage.count({ where: { status: 'FAILED' } }),
      }),
    });
  }

  /** Listing and inspecting failures need PostgreSQL only; connect to Redis on retry. */
  private retryQueue(): Queue<IntegrationEventJob> {
    if (this.shuttingDown) throw new Error('Failed-jobs queue is shutting down');
    if (!this.queue) {
      const queue = new Queue<IntegrationEventJob>(INTEGRATION_EVENTS_QUEUE, {
        connection: redisOptionsFromUrl(this.env.REDIS_URL),
      });
      // ioredis may emit connection errors outside the awaited queue operation. Those
      // operations report a sanitized 503 to the caller; no raw Redis error is logged.
      queue.on('error', () => undefined);
      this.queue = queue;
    }
    return this.queue;
  }

  async list(limit: number, offset: number, eventType?: string) {
    const where = { status: 'FAILED' as const, ...(eventType ? { eventType } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.outboxMessage.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: offset,
        take: limit,
        select: {
          id: true,
          eventType: true,
          status: true,
          attempts: true,
          redispatchCount: true,
          createdAt: true,
          aggregateType: true,
        },
      }),
      this.prisma.outboxMessage.count({ where }),
    ]);
    return { items: rows, total, limit, offset };
  }

  /** The event types that have failed jobs now, with how many. */
  async eventTypes(): Promise<{ eventType: string; count: number }[]> {
    const rows = await this.prisma.outboxMessage.groupBy({
      by: ['eventType'],
      where: { status: 'FAILED' },
      _count: { _all: true },
      orderBy: { eventType: 'asc' },
    });
    return rows.map((r) => ({ eventType: r.eventType, count: r._count._all }));
  }

  async detail(id: string) {
    const row = await this.prisma.outboxMessage.findFirst({
      where: { id, status: 'FAILED' },
      select: {
        id: true,
        eventType: true,
        status: true,
        attempts: true,
        redispatchCount: true,
        createdAt: true,
        aggregateType: true,
        availableAt: true,
        dispatchedAt: true,
        lastError: true,
      },
    });
    if (!row) throw new ApiError(404, 'FAILED_JOB_NOT_FOUND', 'Failed job not found.');
    return { ...row, lastError: safeFailureSummary(row.lastError) };
  }

  async retry(id: string, actorId: string, reason: string, requestId?: string | null) {
    const claimed = await this.prisma.$transaction(async (tx) => {
      const update = await tx.outboxMessage.updateMany({
        where: { id, status: 'FAILED' },
        data: {
          status: 'PENDING',
          // Give this request time to release a retained BullMQ job before relay claims it.
          availableAt: new Date(Date.now() + 30_000),
          lockedUntil: null,
          leaseToken: null,
          attempts: 0,
          redispatchCount: 0,
        },
      });
      if (update.count === 0) return false;
      await this.audit.record(
        {
          actorType: 'USER',
          actorId,
          action: 'failed_job.retried',
          resourceType: 'outbox_message',
          resourceId: id,
          requestId,
          metadata: { reason },
        },
        tx,
      );
      return true;
    });
    if (!claimed) throw new ApiError(409, 'FAILED_JOB_ALREADY_RETRIED', 'Job is no longer failed.');
    // A retained failed BullMQ job occupies the stable outbox ID. Move it back to waiting;
    // the relay's subsequent add with the same ID is de-duplicated by BullMQ.
    try {
      const job = await this.retryQueue().getJob(id);
      if (job) {
        const state = await job.getState();
        if (state === 'failed') {
          await job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
        }
        if (state === 'completed') await job.remove();
      }
    } catch {
      await this.prisma.$transaction(async (tx) => {
        const reverted = await tx.outboxMessage.updateMany({
          where: { id, status: 'PENDING', attempts: 0, lockedUntil: null },
          data: { status: 'FAILED' },
        });
        if (reverted.count === 0) return;
        await this.audit.record(
          {
            actorType: 'USER',
            actorId,
            action: 'failed_job.retry_aborted',
            resourceType: 'outbox_message',
            resourceId: id,
            requestId,
            metadata: { reason },
          },
          tx,
        );
      });
      throw new ApiError(503, 'FAILED_JOB_QUEUE_UNAVAILABLE', 'Retry queue is unavailable.');
    }
    await this.prisma.outboxMessage.updateMany({
      where: { id, status: 'PENDING' },
      data: { availableAt: new Date() },
    });
    return { id, status: 'PENDING' as const };
  }

  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    const queue = this.queue;
    this.queue = undefined;
    if (queue) {
      try {
        await queue.close();
      } catch {
        // A previous connection failure can leave ioredis closed already.
      }
    }
  }
}
