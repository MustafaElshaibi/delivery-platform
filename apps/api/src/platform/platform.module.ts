import { Global, Module } from '@nestjs/common';
import { AuditLogService } from './audit/audit-log.service.js';
import { PrismaService } from './database/prisma.service.js';
import { IdempotencyService } from './idempotency/idempotency.service.js';
import { OutboxWriter } from './messaging/outbox.writer.js';
import { RedisService } from './redis/redis.service.js';

/**
 * Cross-cutting infrastructure shared by every business module in both processes.
 * Business modules live under src/modules/ and must not import each other's internals.
 */
@Global()
@Module({
  providers: [PrismaService, RedisService, OutboxWriter, IdempotencyService, AuditLogService],
  exports: [PrismaService, RedisService, OutboxWriter, IdempotencyService, AuditLogService],
})
export class PlatformModule {}
