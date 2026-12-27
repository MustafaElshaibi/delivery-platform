import { Global, Module } from '@nestjs/common';
import { AuditLogReader } from './audit/audit-log.reader.js';
import { AuditLogRetention } from './audit/audit-log.retention.js';
import { AuditLogService } from './audit/audit-log.service.js';
import { PrismaService } from './database/prisma.service.js';
import { IdempotencyService } from './idempotency/idempotency.service.js';
import { OutboxWriter } from './messaging/outbox.writer.js';
import { TelemetryLifecycle } from './observability/telemetry-lifecycle.js';
import { RedisService } from './redis/redis.service.js';
import { RetentionTargetRegistry } from './retention/retention-targets.js';
import { StaffWorkRegistry } from './staff-work/staff-work.registry.js';
import { OBJECT_STORAGE } from './storage/object-storage.js';
import { S3ObjectStorage } from './storage/s3-object-storage.js';

/**
 * Cross-cutting infrastructure shared by every business module in both processes.
 * Business modules live under src/modules/ and must not import each other's internals.
 */
@Global()
@Module({
  providers: [
    PrismaService,
    RedisService,
    OutboxWriter,
    IdempotencyService,
    AuditLogService,
    AuditLogReader,
    RetentionTargetRegistry,
    StaffWorkRegistry,
    // Registers the audit purge with retention (T-OPS-006).
    AuditLogRetention,
    TelemetryLifecycle,
    // Object storage port (T-STORAGE-001); the worker gets it too (cleanup job).
    { provide: OBJECT_STORAGE, useClass: S3ObjectStorage },
  ],
  exports: [
    PrismaService,
    RedisService,
    OutboxWriter,
    IdempotencyService,
    AuditLogService,
    AuditLogReader,
    RetentionTargetRegistry,
    StaffWorkRegistry,
    OBJECT_STORAGE,
  ],
})
export class PlatformModule {}
