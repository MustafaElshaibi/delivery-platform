import { StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import type { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';

export interface LedgerCsvExport {
  report: string;
  filename: string;
  params: Record<string, string | boolean | undefined>;
  source: Promise<AsyncGenerator<string>>;
  principal: Principal;
  context: RequestContext;
}

/** The audited CSV download of every ledger report. */
export async function auditedLedgerCsv(audit: AuditLogService, out: LedgerCsvExport) {
  // Validation happens while the generator is prepared, before anything is audited or streamed.
  const rows = await out.source;
  await audit.record({
    actorType: 'USER',
    actorId: out.principal.userId,
    action: 'accounting.ledger_report_exported',
    resourceType: 'ledger',
    requestId: out.context.requestId,
    metadata: { report: out.report, ...out.params },
  });
  return new StreamableFile(Readable.from(rows), {
    type: 'text/csv; charset=utf-8',
    disposition: `attachment; filename="${out.filename}"`,
  });
}
