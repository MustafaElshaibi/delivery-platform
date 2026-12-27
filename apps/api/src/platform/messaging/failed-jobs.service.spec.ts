import { safeFailureSummary } from './failed-jobs.service.js';
import { FailedJobsService } from './failed-jobs.service.js';
import { StaffWorkRegistry } from '../staff-work/staff-work.registry.js';
import type { AppEnv } from '../../config/env.js';
import type { AuditLogService } from '../audit/audit-log.service.js';
import type { PrismaService } from '../database/prisma.service.js';

describe('failed job failure summary', () => {
  it('keeps known fixed diagnostics', () => {
    expect(safeFailureSummary('Integration event exhausted retries')).toBe(
      'Integration event exhausted retries',
    );
  });

  it('withholds unknown provider text, including secrets and personal data', () => {
    expect(safeFailureSummary('token=secret for user@example.test')).toBe(
      'Publish failed (details withheld)',
    );
    expect(safeFailureSummary(null)).toBeNull();
  });
});

describe('failed jobs queue lifecycle', () => {
  it('does not open a queue for an API app that never retries and closes twice safely', async () => {
    const service = new FailedJobsService(
      {} as PrismaService,
      {} as AuditLogService,
      {} as AppEnv,
      new StaffWorkRegistry(),
    );
    expect(service['queue']).toBeUndefined();
    await service.onApplicationShutdown();
    await service.onApplicationShutdown();
  });
});
