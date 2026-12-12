import type { TestingModule } from '@nestjs/testing';
import { randomInt, randomUUID } from 'node:crypto';
import pg from 'pg';
import { DomainError } from '../../src/common/errors/domain-error.js';
import { REVERSAL_SOURCE_TYPE } from '../../src/modules/ledger/application/ledger.service.js';
import {
  type AccountSpec,
  type LedgerAccountView,
  LedgerService,
  type PostingLine,
} from '../../src/modules/ledger/ledger.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createIntegrationModule } from '../helpers/integration-module.js';

/**
 * T-LEDGER-001: the ledger invariants hold in PostgreSQL itself, not only in application code.
 * Ledger rows are immutable, so nothing is cleaned up: every test uses fresh owners, codes and
 * source ids.
 */
describe('Ledger (real PostgreSQL, runtime role)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let ledger: LedgerService;
  const run = String(randomInt(0, 1e9));
  const markets: Record<'YER' | 'YER_B' | 'USD', string> = { YER: '', YER_B: '', USD: '' };
  const marketFor = (currency: string) => (currency === 'USD' ? markets.USD : markets.YER);

  beforeAll(async () => {
    moduleRef = await createIntegrationModule(undefined, [LedgerService]);
    prisma = moduleRef.get(PrismaService);
    ledger = moduleRef.get(LedgerService);
    await prisma.$queryRaw`SELECT 1`;
    // Two YER markets (settled separately, D-004) and one USD market.
    for (const [key, currencyCode] of [
      ['YER', 'YER'],
      ['YER_B', 'YER'],
      ['USD', 'USD'],
    ] as const) {
      const market = await prisma.market.create({
        data: {
          code: `ledger-${key.toLowerCase().replace('_', '-')}-${run}`,
          name: `Ledger test ${key}`,
          currencyCode,
          // Markets need a country (D-004 hierarchy); seeded reference data, inactive is fine.
          countryCode: 'YE',
          cashRoundingMinor: 100n,
        },
      });
      markets[key] = market.id;
    }
  });

  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  const source = () => `src-${randomUUID()}`;

  /** A debit-normal and a credit-normal account owned by a fresh merchant. */
  async function accountPair(currency = 'YER', marketId = marketFor(currency)) {
    const ownerId = randomUUID();
    return prisma.$transaction(async (tx) => {
      const asset = await ledger.ensureAccount(tx, {
        code: 'test.receivable',
        ownerType: 'MERCHANT',
        ownerId,
        currency,
        marketId,
        normalSide: 'DEBIT',
      });
      const liability = await ledger.ensureAccount(tx, {
        code: 'test.payable',
        ownerType: 'MERCHANT',
        ownerId,
        currency,
        marketId,
        normalSide: 'CREDIT',
      });
      return { asset, liability };
    });
  }

  const pair = (
    debit: LedgerAccountView,
    credit: LedgerAccountView,
    amountMinor: bigint,
  ): PostingLine[] => [
    { accountId: debit.id, direction: 'DEBIT', amountMinor, currency: debit.currency },
    { accountId: credit.id, direction: 'CREDIT', amountMinor, currency: credit.currency },
  ];

  async function domainCode(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (e) {
      if (e instanceof DomainError) return e.code;
      throw e;
    }
    throw new Error('expected a DomainError');
  }

  const postOnce = (
    lines: PostingLine[],
    sourceId = source(),
    kind = 'test.event',
    marketId = marketFor(lines[0]?.currency ?? 'YER'),
  ) =>
    prisma.$transaction((tx) =>
      ledger.post(tx, { kind, sourceType: 'test_source', sourceId, marketId, lines }),
    );

  describe('accounts', () => {
    it('ensureAccount is idempotent, including platform accounts with no owner', async () => {
      const spec: AccountSpec = {
        code: `test.platform_${run}`,
        ownerType: 'PLATFORM',
        ownerId: null,
        currency: 'YER',
        marketId: markets.YER,
        normalSide: 'DEBIT',
      };
      const first = await prisma.$transaction((tx) => ledger.ensureAccount(tx, spec));
      const second = await prisma.$transaction((tx) => ledger.ensureAccount(tx, spec));
      expect(second.id).toBe(first.id);

      // NULLS NOT DISTINCT: the database refuses a duplicate platform account directly.
      await expect(
        prisma.$executeRaw`INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side, market_id)
          VALUES (gen_random_uuid(), ${spec.code}, 'PLATFORM', NULL, 'YER', 'DEBIT', ${markets.YER}::uuid)`,
      ).rejects.toThrow(/ledger_accounts_platform_key/);

      expect(
        await domainCode(
          prisma.$transaction((tx) => ledger.ensureAccount(tx, { ...spec, normalSide: 'CREDIT' })),
        ),
      ).toBe('LEDGER_ACCOUNT_MISMATCH');
    });

    it('the database rejects malformed accounts', async () => {
      await expect(
        prisma.$executeRaw`INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side, market_id)
          VALUES (gen_random_uuid(), 'test.no_owner', 'MERCHANT', NULL, 'YER', 'DEBIT', ${markets.YER}::uuid)`,
      ).rejects.toThrow(/ledger_accounts_owner_check/);
      await expect(
        prisma.$executeRaw`INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side, market_id)
          VALUES (gen_random_uuid(), 'test.bad_currency', 'MERCHANT', gen_random_uuid(), 'yer', 'DEBIT', ${markets.YER}::uuid)`,
      ).rejects.toThrow(/ledger_accounts_currency_check|does not match its market currency/);
      // An account's currency must be its market's currency (D-004).
      await expect(
        prisma.$executeRaw`INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side, market_id)
          VALUES (gen_random_uuid(), 'test.wrong_market', 'MERCHANT', gen_random_uuid(), 'USD', 'DEBIT', ${markets.YER}::uuid)`,
      ).rejects.toThrow(/does not match its market currency/);
      // New accounts always need a market.
      await expect(
        prisma.$executeRaw`INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side)
          VALUES (gen_random_uuid(), 'test.no_market', 'MERCHANT', gen_random_uuid(), 'YER', 'DEBIT')`,
      ).rejects.toThrow(/ledger_accounts_market_required|does not match its market currency/);
    });
  });

  describe('posting', () => {
    it('records a balanced posting and reports signed balances', async () => {
      const { asset, liability } = await accountPair();
      const result = await postOnce(pair(asset, liability, 12_500n));
      expect(result.replayed).toBe(false);

      const stored = await ledger.getTransaction(result.transactionId);
      expect(stored?.lines).toHaveLength(2);
      expect(await ledger.balance(asset.id)).toMatchObject({
        debitsMinor: 12_500n,
        creditsMinor: 0n,
        balanceMinor: 12_500n,
      });
      expect((await ledger.balance(liability.id)).balanceMinor).toBe(12_500n);
    });

    it('keeps amounts exact beyond Number.MAX_SAFE_INTEGER', async () => {
      const { asset, liability } = await accountPair();
      const big = 9_007_199_254_740_993n;
      await postOnce(pair(asset, liability, big));
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(big);
    });

    it('replays an identical posting without writing again; different lines conflict', async () => {
      const { asset, liability } = await accountPair();
      const sourceId = source();
      const lines = pair(asset, liability, 1_000n);
      const first = await postOnce(lines, sourceId);
      const replay = await postOnce([...lines].reverse(), sourceId);
      expect(replay).toEqual({ transactionId: first.transactionId, replayed: true });
      expect(await prisma.ledgerEntry.count({ where: { accountId: asset.id } })).toBe(1);

      expect(await domainCode(postOnce(pair(asset, liability, 2_000n), sourceId))).toBe(
        'LEDGER_POSTING_CONFLICT',
      );
      // Same source, different kind: a separate event.
      const other = await postOnce(lines, sourceId, 'test.other_event');
      expect(other.transactionId).not.toBe(first.transactionId);
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(2_000n);
    });

    it('concurrent identical postings are recorded exactly once', async () => {
      const { asset, liability } = await accountPair();
      const sourceId = source();
      const lines = pair(asset, liability, 700n);
      const results = await Promise.all(Array.from({ length: 5 }, () => postOnce(lines, sourceId)));
      expect(new Set(results.map((r) => r.transactionId)).size).toBe(1);
      expect(results.filter((r) => !r.replayed)).toHaveLength(1);
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(700n);
    });

    it('rejects unbalanced postings, unknown accounts and currency mismatches before writing', async () => {
      const { asset, liability } = await accountPair();
      const sourceId = source();
      const unbalanced: PostingLine[] = [
        { accountId: asset.id, direction: 'DEBIT', amountMinor: 100n, currency: 'YER' },
        { accountId: liability.id, direction: 'CREDIT', amountMinor: 99n, currency: 'YER' },
      ];
      expect(await domainCode(postOnce(unbalanced, sourceId))).toBe('LEDGER_UNBALANCED');
      expect(
        await domainCode(postOnce(pair(asset, { ...liability, id: randomUUID() }, 5n), sourceId)),
      ).toBe('LEDGER_ACCOUNT_NOT_FOUND');
      expect(
        await domainCode(
          postOnce(
            pair({ ...asset, currency: 'USD' }, { ...liability, currency: 'USD' }, 5n),
            sourceId,
            'test.event',
            markets.YER,
          ),
        ),
      ).toBe('LEDGER_CURRENCY_MISMATCH');
      expect(
        await domainCode(
          prisma.$transaction((tx) =>
            ledger.post(tx, {
              kind: 'test.event',
              sourceType: REVERSAL_SOURCE_TYPE,
              sourceId,
              marketId: markets.YER,
              lines: pair(asset, liability, 5n),
            }),
          ),
        ),
      ).toBe('LEDGER_INVALID_POSTING');
      expect(await prisma.ledgerTransaction.count({ where: { sourceId } })).toBe(0);
    });

    it('keeps currencies and markets apart', async () => {
      const yer = await accountPair('YER');
      const usd = await accountPair('USD');
      await postOnce(pair(yer.asset, yer.liability, 50_000n));
      await postOnce(pair(usd.asset, usd.liability, 25n));
      expect((await ledger.balance(yer.asset.id)).balanceMinor).toBe(50_000n);

      // Same currency (YER), different market: one posting may never mix them.
      const other = await accountPair('YER', markets.YER_B);
      expect(await domainCode(postOnce(pair(yer.asset, other.liability, 10n)))).toBe(
        'LEDGER_MARKET_MISMATCH',
      );
      await expect(
        prisma.$transaction(async (tx) => {
          const id = randomUUID();
          await tx.$executeRaw`INSERT INTO ledger_transactions (id, kind, source_type, source_id, market_id)
            VALUES (${id}::uuid, 'test.raw', 'test_source', ${source()}, ${markets.YER}::uuid)`;
          for (const [accountId, direction] of [
            [yer.asset.id, 'DEBIT'],
            [other.liability.id, 'CREDIT'],
          ] as const) {
            await tx.$executeRaw`INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
              VALUES (gen_random_uuid(), ${id}::uuid, ${accountId}::uuid, ${direction}::"LedgerSide", 10, 'YER')`;
          }
        }),
      ).rejects.toThrow(/differs from transaction market/);
      expect(await ledger.balance(usd.asset.id)).toMatchObject({
        currency: 'USD',
        balanceMinor: 25n,
      });
    });
  });

  describe('database-enforced invariants (application bypassed with raw SQL)', () => {
    /** Inserts a ledger transaction plus the given entries in one DB transaction. */
    function rawPosting(
      entries: { accountId: string; direction: string; amount: bigint; currency: string }[],
    ) {
      return prisma.$transaction(async (tx) => {
        const id = randomUUID();
        await tx.$executeRaw`INSERT INTO ledger_transactions (id, kind, source_type, source_id, market_id)
          VALUES (${id}::uuid, 'test.raw', 'test_source', ${source()}, ${markets.YER}::uuid)`;
        for (const e of entries) {
          await tx.$executeRaw`INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
            VALUES (gen_random_uuid(), ${id}::uuid, ${e.accountId}::uuid, ${e.direction}::"LedgerSide", ${e.amount}, ${e.currency})`;
        }
        return id;
      });
    }

    it('rejects an unbalanced or single-entry transaction at commit', async () => {
      const { asset, liability } = await accountPair();
      await expect(
        rawPosting([
          { accountId: asset.id, direction: 'DEBIT', amount: 100n, currency: 'YER' },
          { accountId: liability.id, direction: 'CREDIT', amount: 90n, currency: 'YER' },
        ]),
      ).rejects.toThrow(/not balanced/);
      await expect(
        rawPosting([{ accountId: asset.id, direction: 'DEBIT', amount: 100n, currency: 'YER' }]),
      ).rejects.toThrow(/at least two entries/);
      await expect(rawPosting([])).rejects.toThrow(/at least two entries/);
      expect(await prisma.ledgerEntry.count({ where: { accountId: asset.id } })).toBe(0);
    });

    it('rejects zero/negative amounts and a currency that differs from the account', async () => {
      const { asset, liability } = await accountPair();
      await expect(
        rawPosting([
          { accountId: asset.id, direction: 'DEBIT', amount: 0n, currency: 'YER' },
          { accountId: liability.id, direction: 'CREDIT', amount: 0n, currency: 'YER' },
        ]),
      ).rejects.toThrow(/ledger_entries_amount_positive_check/);
      await expect(
        rawPosting([
          { accountId: asset.id, direction: 'DEBIT', amount: 10n, currency: 'USD' },
          { accountId: liability.id, direction: 'CREDIT', amount: 10n, currency: 'USD' },
        ]),
      ).rejects.toThrow(/ledger_entries_account_id_currency_fkey|foreign key/i);
    });

    it('refuses to append entries to a committed transaction, even balanced ones', async () => {
      const { asset, liability } = await accountPair();
      const { transactionId } = await postOnce(pair(asset, liability, 300n));
      await expect(
        prisma.$transaction(async (tx) => {
          for (const [accountId, direction] of [
            [asset.id, 'DEBIT'],
            [liability.id, 'CREDIT'],
          ] as const) {
            await tx.$executeRaw`INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
              VALUES (gen_random_uuid(), ${transactionId}::uuid, ${accountId}::uuid, ${direction}::"LedgerSide", 1000, 'YER')`;
          }
        }),
      ).rejects.toThrow(/is closed/);
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(300n);
    });

    it('stamps created_txid itself; a forged value is ignored', async () => {
      const { asset, liability } = await accountPair();
      const { id, txid } = await prisma.$transaction(async (tx) => {
        const txId = randomUUID();
        await tx.$executeRaw`INSERT INTO ledger_transactions (id, kind, source_type, source_id, created_txid, market_id)
          VALUES (${txId}::uuid, 'test.raw', 'test_source', ${source()}, 1, ${markets.YER}::uuid)`;
        for (const [accountId, direction] of [
          [asset.id, 'DEBIT'],
          [liability.id, 'CREDIT'],
        ] as const) {
          await tx.$executeRaw`INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
            VALUES (gen_random_uuid(), ${txId}::uuid, ${accountId}::uuid, ${direction}::"LedgerSide", 10, 'YER')`;
        }
        const [row] = await tx.$queryRaw<{ txid: bigint }[]>`SELECT txid_current() AS txid`;
        return { id: txId, txid: row!.txid };
      });
      const stored = await prisma.ledgerTransaction.findUniqueOrThrow({ where: { id } });
      expect(stored.createdTxid).toBe(txid);
      expect(stored.createdTxid).not.toBe(1n);
    });

    it('the runtime role cannot update, delete or truncate ledger rows', async () => {
      const { asset, liability } = await accountPair();
      const { transactionId } = await postOnce(pair(asset, liability, 400n));
      const denied = /permission denied/;
      await expect(
        prisma.$executeRaw`UPDATE ledger_entries SET amount_minor = 1 WHERE transaction_id = ${transactionId}::uuid`,
      ).rejects.toThrow(denied);
      await expect(
        prisma.$executeRaw`DELETE FROM ledger_entries WHERE transaction_id = ${transactionId}::uuid`,
      ).rejects.toThrow(denied);
      await expect(
        prisma.$executeRaw`UPDATE ledger_transactions SET kind = 'tampered' WHERE id = ${transactionId}::uuid`,
      ).rejects.toThrow(denied);
      await expect(prisma.$executeRawUnsafe('DELETE FROM ledger_accounts')).rejects.toThrow(denied);
      for (const table of ['ledger_entries', 'ledger_transactions', 'ledger_accounts']) {
        await expect(prisma.$executeRawUnsafe(`TRUNCATE ${table}`)).rejects.toThrow(denied);
      }
      // Nor can it switch the guards off: only the owner (migrations) can run DDL.
      await expect(
        prisma.$executeRawUnsafe(
          'ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_immutable',
        ),
      ).rejects.toThrow(/must be owner/);
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(400n);
    });

    it('immutability triggers also stop the table owner (defence in depth)', async () => {
      const ownerUrl = process.env.MIGRATION_DATABASE_URL;
      expect(ownerUrl).toBeDefined();
      const { asset, liability } = await accountPair();
      const { transactionId } = await postOnce(pair(asset, liability, 500n));
      const owner = new pg.Client({ connectionString: ownerUrl });
      await owner.connect();
      try {
        const immutable = /immutable/;
        await expect(
          owner.query('UPDATE ledger_entries SET amount_minor = 1 WHERE transaction_id = $1', [
            transactionId,
          ]),
        ).rejects.toThrow(immutable);
        await expect(
          owner.query('DELETE FROM ledger_transactions WHERE id = $1', [transactionId]),
        ).rejects.toThrow(immutable);
        // Settlement's foreign keys refuse a plain TRUNCATE before any trigger runs, so CASCADE
        // is what proves the trigger itself stops the owner.
        await expect(owner.query('TRUNCATE ledger_entries')).rejects.toThrow(/cannot truncate/);
        await expect(owner.query('TRUNCATE ledger_entries CASCADE')).rejects.toThrow(immutable);

        // Second line of defence: even with the append guard switched off (owner only, rolled
        // back), an entry added to a committed transaction trips the per-entry balance check.
        await owner.query('BEGIN');
        await owner.query(
          'ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_same_db_transaction',
        );
        await owner.query(
          `INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
           VALUES (gen_random_uuid(), $1, $2, 'DEBIT', 1, 'YER')`,
          [transactionId, asset.id],
        );
        await expect(owner.query('COMMIT')).rejects.toThrow(/not balanced/);
      } finally {
        await owner.end();
      }
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(500n);
    });
  });

  describe('reversal', () => {
    it('zeroes the effect, happens at most once, and cannot itself be reversed', async () => {
      const { asset, liability } = await accountPair();
      const { transactionId } = await postOnce(pair(asset, liability, 9_000n));

      const reversal = await prisma.$transaction((tx) =>
        ledger.reverse(tx, { transactionId, reason: 'Order cancelled' }),
      );
      expect(reversal.replayed).toBe(false);
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(0n);
      expect(await ledger.balance(liability.id)).toMatchObject({
        debitsMinor: 9_000n,
        creditsMinor: 9_000n,
        balanceMinor: 0n,
      });
      const original = await ledger.getTransaction(transactionId);
      expect(original?.reversedById).toBe(reversal.transactionId);

      // Replays (any reason) return the same reversal.
      const again = await prisma.$transaction((tx) =>
        ledger.reverse(tx, { transactionId, reason: 'clicked twice' }),
      );
      expect(again).toEqual({ transactionId: reversal.transactionId, replayed: true });

      expect(
        await domainCode(
          prisma.$transaction((tx) =>
            ledger.reverse(tx, { transactionId: reversal.transactionId, reason: 'undo the undo' }),
          ),
        ),
      ).toBe('LEDGER_REVERSAL_NOT_REVERSIBLE');
      expect(
        await domainCode(
          prisma.$transaction((tx) =>
            ledger.reverse(tx, { transactionId: randomUUID(), reason: 'x' }),
          ),
        ),
      ).toBe('LEDGER_TRANSACTION_NOT_FOUND');
    });

    it('concurrent reversals produce exactly one reversal', async () => {
      const { asset, liability } = await accountPair();
      const { transactionId } = await postOnce(pair(asset, liability, 600n));
      const results = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          prisma.$transaction((tx) =>
            ledger.reverse(tx, { transactionId, reason: `attempt ${i}` }),
          ),
        ),
      );
      expect(new Set(results.map((r) => r.transactionId)).size).toBe(1);
      expect(await prisma.ledgerTransaction.count({ where: { reversesId: transactionId } })).toBe(
        1,
      );
      expect((await ledger.balance(asset.id)).balanceMinor).toBe(0n);
    });

    it('the database refuses a second reversal and a reversal of a reversal', async () => {
      const { asset, liability } = await accountPair();
      const { transactionId } = await postOnce(pair(asset, liability, 800n));
      const reversal = await prisma.$transaction((tx) =>
        ledger.reverse(tx, { transactionId, reason: 'test' }),
      );
      const rawReversal = (reversesId: string) =>
        prisma.$transaction(async (tx) => {
          const id = randomUUID();
          await tx.$executeRaw`INSERT INTO ledger_transactions (id, kind, source_type, source_id, reverses_id, market_id)
            VALUES (${id}::uuid, 'test.raw_reversal', 'test_source', ${source()}, ${reversesId}::uuid, ${markets.YER}::uuid)`;
          for (const [accountId, direction] of [
            [asset.id, 'DEBIT'],
            [liability.id, 'CREDIT'],
          ] as const) {
            await tx.$executeRaw`INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
              VALUES (gen_random_uuid(), ${id}::uuid, ${accountId}::uuid, ${direction}::"LedgerSide", 800, 'YER')`;
          }
        });
      await expect(rawReversal(transactionId)).rejects.toThrow(/reverses_id|unique/i);
      await expect(rawReversal(reversal.transactionId)).rejects.toThrow(/cannot be reversed/);
    });
  });
});
