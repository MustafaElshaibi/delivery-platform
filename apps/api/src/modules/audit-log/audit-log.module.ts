import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { AuditLogView } from './application/audit-log-view.service.js';
import { AuditLogController } from './presentation/audit-log.controller.js';

/**
 * The staff view of the audit trail (ADR-0040). Owns no table: `audit_logs` stays with
 * platform/audit, read through its AuditLogReader; identity supplies the actor names. It is a
 * module of its own so that platform code does not depend on a business module for them.
 */
@Module({
  imports: [IdentityModule],
  controllers: [AuditLogController],
  providers: [AuditLogView],
})
export class AuditLogModule {}
