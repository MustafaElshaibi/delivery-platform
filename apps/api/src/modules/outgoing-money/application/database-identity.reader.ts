import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/**
 * `system_identifier:timeline_id:database oid` (ADR-0043). A new cluster changes the identifier,
 * point-in-time recovery and promotion change the timeline, a dump restored into a new database
 * changes the oid. The functions are executable by every role on PostgreSQL 18.
 *
 * The timeline is read from the current WAL position, not from `pg_control_checkpoint()`: after a
 * standby is promoted the control file keeps the old timeline until the next checkpoint ends.
 * On a server still in recovery the query fails, and the gate stays closed.
 */
@Injectable()
export class DatabaseIdentityReader {
  async read(tx: TransactionClient): Promise<string> {
    const rows = await tx.$queryRaw<{ identity: string }[]>`
      SELECT (SELECT system_identifier FROM pg_control_system())::text
             || ':' || ('x' || substr(pg_walfile_name(pg_current_wal_insert_lsn()), 1, 8))::bit(32)::int
             || ':' || (SELECT oid FROM pg_database WHERE datname = current_database())::text
             AS identity`;
    const identity = rows[0]?.identity;
    if (!identity) throw new Error('DATABASE_IDENTITY_UNREADABLE');
    return identity;
  }
}
