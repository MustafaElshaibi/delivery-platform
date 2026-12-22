import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import pg from 'pg';
import { type AppEnv, parseEnv } from '../../src/config/env.js';
import { DatabaseIdentityReader } from '../../src/modules/outgoing-money/application/database-identity.reader.js';
import { OutgoingMoneyGate } from '../../src/modules/outgoing-money/application/outgoing-money-gate.service.js';
import { OutgoingMoneyService } from '../../src/modules/outgoing-money/application/outgoing-money.service.js';
import { OutgoingMoneyWaitingRegistry } from '../../src/modules/outgoing-money/application/waiting-work.registry.js';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { withOwner } from '../helpers/outgoing-money.js';

/**
 * ADR-0043 on a real second database: a migrated database whose identity two people confirmed is
 * copied (`CREATE DATABASE ... TEMPLATE`, the file-level copy of everything, confirmations
 * included). The copy holds; the original stays open. Both are dropped afterwards.
 */
describe('a restored copy of the database (real PostgreSQL)', () => {
  const env = parseEnv(process.env);
  const name = new URL(env.DATABASE_URL).pathname.slice(1);
  const original = `${name}_om_original`;
  const copy = `${name}_om_copy`;
  const at = (url: string, database: string) => {
    const next = new URL(url);
    next.pathname = `/${database}`;
    return next.toString();
  };
  const drop = (db: pg.Client, database: string) =>
    db.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  const logger = { setContext: () => {}, error: () => {}, warn: () => {}, info: () => {} };
  const open: PrismaService[] = [];

  /** The module's services against one database, as a production process would see it. */
  function on(database: string) {
    const prisma = new PrismaService({ ...env, DATABASE_URL: at(env.DATABASE_URL, database) });
    open.push(prisma);
    const production = { ...env, NODE_ENV: 'production' } as AppEnv;
    const gate = new OutgoingMoneyGate(
      prisma,
      new DatabaseIdentityReader(),
      production,
      logger as never,
    );
    const service = new OutgoingMoneyService(
      prisma,
      gate,
      new OutgoingMoneyWaitingRegistry(),
      new AuditLogService(prisma),
    );
    return { prisma, gate, service };
  }

  beforeAll(async () => {
    await withOwner(async (db) => {
      await drop(db, copy);
      await drop(db, original);
      await db.query(`CREATE DATABASE "${original}"`);
    });
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: resolve(import.meta.dirname, '../..'),
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: at(process.env.MIGRATION_DATABASE_URL!, original),
        DATABASE_URL: at(process.env.MIGRATION_DATABASE_URL!, original),
      },
      stdio: 'pipe',
      shell: process.platform === 'win32',
    });
  }, 180_000);

  afterAll(async () => {
    await Promise.all(open.map((prisma) => prisma.$disconnect()));
    await withOwner(async (db) => {
      await drop(db, copy);
      await drop(db, original);
    });
  }, 60_000);

  it('holds the copy that carries the confirmation of the original', async () => {
    const before = on(original);
    const inTx = (work: (tx: TransactionClient) => Promise<void>) =>
      before.prisma.$transaction(work);
    expect((await before.gate.peek()).causes).toEqual(['DATABASE_IDENTITY_UNCONFIRMED']);
    await inTx((tx) =>
      before.service.proposeRelease(tx, 'First start: nothing was ever sent from here.', {
        userId: randomUUID(),
      }),
    );
    const proposal = await before.prisma.outgoingMoneyReleaseProposal.findFirstOrThrow();
    await inTx((tx) => before.service.approve(tx, proposal.id, { userId: randomUUID() }));
    const confirmed = await before.gate.peek();
    expect(confirmed.causes).toEqual([]);

    await before.prisma.$disconnect();
    await withOwner((db) => db.query(`CREATE DATABASE "${copy}" TEMPLATE "${original}"`));

    const restored = await on(copy).gate.peek();
    expect(restored.confirmedIdentity).toBe(confirmed.currentIdentity);
    expect(restored.currentIdentity).not.toBe(confirmed.currentIdentity);
    // Same cluster and timeline, another database: only the oid tells them apart.
    expect(restored.currentIdentity!.split(':').slice(0, 2)).toEqual(
      confirmed.currentIdentity!.split(':').slice(0, 2),
    );
    expect(restored.causes).toEqual(['DATABASE_IDENTITY_CHANGED']);
    expect((await on(original).gate.peek()).causes).toEqual([]);
  }, 120_000);
});
