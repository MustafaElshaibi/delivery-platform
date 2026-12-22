import { Inject, Injectable } from '@nestjs/common';
import { type ConfiguredPurpose, keyRing } from '../../common/security/key-rings.js';
import {
  decryptSecret,
  encryptSecret,
  keyId,
  type KeyRing,
  secretState,
} from '../../common/security/secret-box.js';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit/audit-log.service.js';
import { PrismaService, type TransactionClient } from '../database/prisma.service.js';
import type { SealedColumn } from './sealed-column.js';

/**
 * `dry-run` counts; `apply` re-encrypts to the current key and format, then counts again;
 * `check` counts and passes only when no value needs a previous key.
 */
export type RotationMode = 'dry-run' | 'apply' | 'check';

export interface ColumnReport {
  table: string;
  column: string;
  total: number;
  /** Current key, current format. */
  current: number;
  /** Current key, format without a key id. */
  legacy: number;
  /** Needs a previous key. */
  previousKey: number;
  unreadable: number;
  /** Written by this run (apply only). */
  rewrapped: number;
  /** Row ids, never values; at most 20. */
  unreadableIds: string[];
}

export interface RotationReport {
  mode: RotationMode;
  columns: ColumnReport[];
  clean: boolean;
}

export interface RotationOptions {
  mode: RotationMode;
  batchSize?: number;
  /** Limits the run to these rows (tests share one database). */
  onlyIds?: readonly string[];
  /** Test seam: called with the batch locked (apply) and after it committed. */
  hooks?: {
    locked?: (column: SealedColumn, ids: string[]) => Promise<void>;
    committed?: (column: SealedColumn) => Promise<void>;
  };
}

interface Row {
  id: string;
  sealed: string;
}

const UNREADABLE_IDS = 20;

/**
 * Re-encryption of stored values (ASVS V11.2.2, docs/runbooks/key-rotation.md). Resumable by
 * construction: a value already under the current key is left alone, so an interrupted run is
 * simply run again. Safe beside a running API: each batch locks its rows and replaces a value only
 * while it is still the one it read.
 */
@Injectable()
export class KeyRotationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async run(columns: readonly SealedColumn[], options: RotationOptions): Promise<RotationReport> {
    const reports: ColumnReport[] = [];
    for (const column of columns) {
      const rewrapped = options.mode === 'apply' ? await this.rewrap(column, options) : 0;
      // Counted after the writes, so the answer describes what is stored now.
      reports.push({ ...(await this.count(column, options)), rewrapped });
    }
    const clean = reports.every(
      (r) =>
        r.unreadable === 0 &&
        (options.mode === 'dry-run' || r.previousKey === 0) &&
        (options.mode !== 'apply' || r.legacy === 0),
    );
    if (options.mode === 'apply') {
      await this.audit.record({
        actorType: 'SYSTEM',
        action: 'security.key_rotation_run',
        resourceType: 'encryption_key',
        metadata: {
          clean,
          columns: reports.map(({ unreadableIds: _ids, ...counts }) => counts),
        },
      });
    }
    return { mode: options.mode, columns: reports, clean };
  }

  private async rewrap(column: SealedColumn, options: RotationOptions): Promise<number> {
    const ring = this.ring(column.purpose);
    if (!ring) return 0;
    let after: string | null = null;
    let total = 0;
    for (;;) {
      const batch: { last: string | null; written: number } = await this.prisma.$transaction(
        async (tx) => {
          const rows = await this.page(tx, column, after, options, true);
          if (rows.length === 0) return { last: null, written: 0 };
          await options.hooks?.locked?.(
            column,
            rows.map((r) => r.id),
          );
          if (column.guarded) {
            await tx.$executeRaw`SELECT set_config('dp.key_rotation', 'on', true)`;
          }
          let written = 0;
          for (const row of rows) {
            const state = secretState(ring, row.sealed);
            if (state === 'CURRENT' || state === 'UNREADABLE') continue;
            const next = encryptSecret(ring, decryptSecret(ring, row.sealed));
            written += await tx.$executeRaw`
              UPDATE ${Prisma.raw(`"${column.table}"`)}
                 SET ${Prisma.raw(`"${column.column}"`)} = ${next}
               WHERE id = ${row.id}::uuid
                 AND ${Prisma.raw(`"${column.column}"`)} = ${row.sealed}`;
          }
          if (written > 0) {
            await this.audit.record(
              {
                actorType: 'SYSTEM',
                action: 'security.secrets_rewrapped',
                resourceType: 'encrypted_column',
                resourceId: `${column.table}.${column.column}`,
                metadata: { rewrapped: written, keyId: keyId(ring.current) },
              },
              tx,
            );
          }
          return { last: rows.at(-1)!.id, written };
        },
        { timeout: 60_000 },
      );
      if (!batch.last) return total;
      after = batch.last;
      total += batch.written;
      await options.hooks?.committed?.(column);
    }
  }

  private async count(column: SealedColumn, options: RotationOptions): Promise<ColumnReport> {
    const report: ColumnReport = {
      table: column.table,
      column: column.column,
      total: 0,
      current: 0,
      legacy: 0,
      previousKey: 0,
      unreadable: 0,
      rewrapped: 0,
      unreadableIds: [],
    };
    const ring = this.ring(column.purpose);
    let after: string | null = null;
    for (;;) {
      const rows: Row[] = await this.page(this.prisma, column, after, options, false);
      if (rows.length === 0) return report;
      for (const row of rows) {
        // Without any key for the purpose, nothing stored under it can be read.
        const state = ring ? secretState(ring, row.sealed) : 'UNREADABLE';
        report.total += 1;
        if (state === 'CURRENT') report.current += 1;
        else if (state === 'LEGACY') report.legacy += 1;
        else if (state === 'PREVIOUS_KEY') report.previousKey += 1;
        else {
          report.unreadable += 1;
          if (report.unreadableIds.length < UNREADABLE_IDS) report.unreadableIds.push(row.id);
        }
      }
      after = rows.at(-1)!.id;
    }
  }

  private ring(purpose: ConfiguredPurpose): KeyRing | undefined {
    return keyRing(this.env, purpose);
  }

  private page(
    client: TransactionClient | PrismaService,
    column: SealedColumn,
    after: string | null,
    options: RotationOptions,
    lock: boolean,
  ): Promise<Row[]> {
    const value = Prisma.raw(`"${column.column}"`);
    const only = options.onlyIds
      ? Prisma.sql`AND id = ANY(${[...options.onlyIds]}::uuid[])`
      : Prisma.empty;
    return client.$queryRaw<Row[]>`
      SELECT id::text AS id, ${value} AS sealed
        FROM ${Prisma.raw(`"${column.table}"`)}
       WHERE ${value} IS NOT NULL
         AND (${after}::uuid IS NULL OR id > ${after}::uuid)
         ${only}
       ORDER BY id
       LIMIT ${options.batchSize ?? 100}
       ${lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty}`;
  }
}
