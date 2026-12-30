import type { TestingModule } from '@nestjs/testing';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { decryptSecret, encryptSecret, keyId } from '../../src/common/security/secret-box.js';
import type { ConfiguredPurpose } from '../../src/common/security/key-rings.js';
import { parseEnv } from '../../src/config/env.js';
import { COMMUNICATIONS_SEALED_COLUMNS } from '../../src/modules/communications/communications.public.js';
import { IDENTITY_SEALED_COLUMNS } from '../../src/modules/identity/identity.public.js';
import { PAYMENTS_SEALED_COLUMNS } from '../../src/modules/payments/payments.public.js';
import { SETTLEMENT_SEALED_COLUMNS } from '../../src/modules/settlement/settlement.public.js';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import {
  KeyRotationService,
  type RotationOptions,
} from '../../src/platform/key-rotation/key-rotation.service.js';
import { createIntegrationModule } from '../helpers/integration-module.js';

const COLUMNS = [
  ...IDENTITY_SEALED_COLUMNS,
  ...COMMUNICATIONS_SEALED_COLUMNS,
  ...PAYMENTS_SEALED_COLUMNS,
  ...SETTLEMENT_SEALED_COLUMNS,
];
const PURPOSES: ConfiguredPurpose[] = ['mfa', 'communication-credentials', 'payout-details'];
const newKey = () => randomBytes(32).toString('base64');
const keys = (): Record<ConfiguredPurpose, string> => ({
  mfa: newKey(),
  'communication-credentials': newKey(),
  'payout-details': newKey(),
});

/** A value as the releases before key ids wrote it. */
function oldFormat(keyBase64: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), body]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

interface Seeded {
  users: string[];
  provider: string;
  config: string;
  account: string;
  destinations: string[];
  ids: string[];
}

describe('encryption key rotation (real PostgreSQL)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let marketId: string;
  const before = keys();
  const after = keys();

  beforeAll(async () => {
    moduleRef = await createIntegrationModule();
    prisma = moduleRef.get(PrismaService);
    const code = `rot-${randomUUID().slice(0, 8)}`;
    const market = await prisma.market.create({
      data: {
        code,
        name: code,
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
      },
    });
    marketId = market.id;
  });
  afterAll(async () => {
    await moduleRef.close();
  });

  /** The service as a server configured with these keys runs it. */
  function rotation(
    current: Record<ConfiguredPurpose, string>,
    previous?: Record<ConfiguredPurpose, string>,
  ): KeyRotationService {
    const env = parseEnv({
      ...process.env,
      MFA_ENCRYPTION_KEY: current.mfa,
      MFA_ENCRYPTION_PREVIOUS_KEYS: previous?.mfa ?? '',
      COMMUNICATION_CREDENTIALS_KEY: current['communication-credentials'],
      COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS: previous?.['communication-credentials'] ?? '',
      PAYOUT_DETAILS_KEY: current['payout-details'],
      PAYOUT_DETAILS_PREVIOUS_KEYS: previous?.['payout-details'] ?? '',
    });
    return new KeyRotationService(prisma, moduleRef.get(AuditLogService), env);
  }

  const sealed = (purpose: ConfiguredPurpose, key: string, value: string) =>
    encryptSecret({ purpose, current: key, previous: [] }, value);
  const readWith = (purpose: ConfiguredPurpose, key: string, value: string) =>
    decryptSecret({ purpose, current: key, previous: [] }, value);

  /** Five users, two providers and two payout destinations under `before`, both formats. */
  async function seed(): Promise<Seeded> {
    const users: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const value = `totp-${i}`;
      const user = await prisma.user.create({
        data: {
          email: `rot-${randomUUID()}@example.test`,
          passwordHash: 'unused',
          displayName: 'Rotation',
          mfaSecretEnc: i % 2 ? oldFormat(before.mfa, value) : sealed('mfa', before.mfa, value),
        },
      });
      users.push(user.id);
    }
    const provider = await prisma.messageProvider.create({
      data: {
        code: `rot-${randomUUID().slice(0, 8)}`,
        adapter: 'twilio',
        encryptedCredentials: oldFormat(before['communication-credentials'], '{"a":"1"}'),
      },
    });
    const config = await prisma.paymentProviderConfig.create({
      data: {
        providerKey: `retired-rot-${randomUUID()}`,
        mode: 'SANDBOX',
        encryptedCredentials: sealed(
          'communication-credentials',
          before['communication-credentials'],
          '{"b":"2"}',
        ),
      },
    });
    const destinations: string[] = [];
    for (const format of ['v1', 'v2']) {
      const value = '{"iban":"test"}';
      const row = await prisma.payoutDestination.create({
        data: {
          partyType: 'COURIER',
          partyId: randomUUID(),
          marketId,
          currency: 'YER',
          method: 'BANK_TRANSFER',
          version: 1,
          encryptedDetails:
            format === 'v1'
              ? oldFormat(before['payout-details'], value)
              : sealed('payout-details', before['payout-details'], value),
          maskedDetails: '****',
          proposedBy: users[0]!,
        },
      });
      destinations.push(row.id);
    }
    const account = await prisma.payoutProviderAccount.create({
      data: {
        providerKey: `rot-${randomUUID().slice(0, 8)}`,
        encryptedWebhookSecret: sealed(
          'communication-credentials',
          before['communication-credentials'],
          'current-secret',
        ),
        encryptedPreviousWebhookSecret: sealed(
          'communication-credentials',
          before['communication-credentials'],
          'previous-secret',
        ),
        previousSecretExpiresAt: new Date(Date.now() + 3_600_000),
        rotatedAt: new Date(),
        updatedBy: users[0]!,
      },
    });
    return {
      users,
      provider: provider.id,
      config: config.id,
      account: account.id,
      destinations,
      ids: [...users, provider.id, config.id, account.id, ...destinations],
    };
  }

  const userSecrets = async (ids: string[]) =>
    (
      await prisma.user.findMany({
        where: { id: { in: ids } },
        orderBy: { id: 'asc' },
        select: { mfaSecretEnc: true },
      })
    ).map((u) => u.mfaSecretEnc!);

  async function values(s: Seeded) {
    const provider = await prisma.messageProvider.findUniqueOrThrow({ where: { id: s.provider } });
    const config = await prisma.paymentProviderConfig.findUniqueOrThrow({
      where: { id: s.config },
    });
    const destinations = await prisma.payoutDestination.findMany({
      where: { id: { in: s.destinations } },
      orderBy: { id: 'asc' },
    });
    const account = await prisma.payoutProviderAccount.findUniqueOrThrow({
      where: { id: s.account },
    });
    return {
      users: await userSecrets(s.users),
      accountSecrets: [account.encryptedWebhookSecret, account.encryptedPreviousWebhookSecret!],
      credentials: [provider.encryptedCredentials!, config.encryptedCredentials!],
      details: destinations.map((d) => d.encryptedDetails),
    };
  }

  const counts = (report: Awaited<ReturnType<KeyRotationService['run']>>) =>
    Object.fromEntries(
      report.columns.map((c) => [
        c.table === 'payout_provider_accounts' ? c.column : c.table,
        [c.total, c.current, c.legacy, c.previousKey, c.unreadable, c.rewrapped],
      ]),
    );

  it('counts without writing, and the check refuses while old keys are needed', async () => {
    const s = await seed();
    const stored = await values(s);
    const service = rotation(after, before);
    const dry = await service.run(COLUMNS, { mode: 'dry-run', onlyIds: s.ids });
    expect(dry.clean).toBe(true);
    // [total, current, old format, previous key, unreadable, rewritten]
    expect(counts(dry)).toEqual({
      users: [5, 0, 0, 5, 0, 0],
      message_providers: [1, 0, 0, 1, 0, 0],
      payment_provider_configs: [1, 0, 0, 1, 0, 0],
      payout_destinations: [2, 0, 0, 2, 0, 0],
      encrypted_webhook_secret: [1, 0, 0, 1, 0, 0],
      encrypted_previous_webhook_secret: [1, 0, 0, 1, 0, 0],
    });
    expect((await service.run(COLUMNS, { mode: 'check', onlyIds: s.ids })).clean).toBe(false);
    expect(await values(s)).toEqual(stored);
  });

  it('resumes after an interruption, and a second run changes nothing', async () => {
    const s = await seed();
    const service = rotation(after, before);
    const options: RotationOptions = { mode: 'apply', batchSize: 2, onlyIds: s.ids };
    await expect(
      service.run(COLUMNS, {
        ...options,
        hooks: {
          committed: () => Promise.reject(new Error('interrupted')),
        },
      }),
    ).rejects.toThrow('interrupted');
    const half = await userSecrets(s.users);
    expect(half.filter((v) => v.split('.')[1] === keyId(after.mfa))).toHaveLength(2);

    const report = await service.run(COLUMNS, options);
    expect(report.clean).toBe(true);
    expect(counts(report)).toEqual({
      users: [5, 5, 0, 0, 0, 3],
      message_providers: [1, 1, 0, 0, 0, 1],
      payment_provider_configs: [1, 1, 0, 0, 0, 1],
      payout_destinations: [2, 2, 0, 0, 0, 2],
      encrypted_webhook_secret: [1, 1, 0, 0, 0, 1],
      encrypted_previous_webhook_secret: [1, 1, 0, 0, 0, 1],
    });

    // Everything now reads with the new keys alone, so the old ones can go.
    const stored = await values(s);
    expect(stored.users.map((v) => readWith('mfa', after.mfa, v))).toEqual(
      [0, 1, 2, 3, 4].map((i) => `totp-${i}`),
    );
    expect(
      stored.credentials.map((v) =>
        readWith('communication-credentials', after['communication-credentials'], v),
      ),
    ).toEqual(['{"a":"1"}', '{"b":"2"}']);
    expect(
      stored.details.map((v) => readWith('payout-details', after['payout-details'], v)),
    ).toEqual(['{"iban":"test"}', '{"iban":"test"}']);
    expect(
      stored.accountSecrets.map((v) =>
        readWith('communication-credentials', after['communication-credentials'], v),
      ),
    ).toEqual(['current-secret', 'previous-secret']);
    expect((await rotation(after).run(COLUMNS, { mode: 'check', onlyIds: s.ids })).clean).toBe(
      true,
    );

    const again = await service.run(COLUMNS, options);
    expect(again.clean).toBe(true);
    expect(again.columns.map((c) => c.rewrapped)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await values(s)).toEqual(stored);

    const audit = await prisma.auditLog.findMany({
      where: { action: { in: ['security.secrets_rewrapped', 'security.key_rotation_run'] } },
      orderBy: { occurredAt: 'desc' },
      take: 20,
    });
    expect(audit.length).toBeGreaterThan(0);
    const text = JSON.stringify(audit.map((a) => a.metadata));
    for (const secret of [...PURPOSES.flatMap((p) => [before[p], after[p]]), ...stored.users]) {
      expect(text).not.toContain(secret);
    }
  });

  it('does not overwrite a value written while it runs', async () => {
    const s = await seed();
    const [first, , third] = [...s.users].sort();
    const written = {
      locked: sealed('mfa', after.mfa, 'new secret for a locked row'),
      later: sealed('mfa', after.mfa, 'new secret for a later row'),
    };
    let blocked: Promise<unknown> | undefined;
    let waited = false;
    const report = await rotation(after, before).run(COLUMNS, {
      mode: 'apply',
      batchSize: 2,
      onlyIds: s.ids,
      hooks: {
        locked: async (column, ids) => {
          if (column.table !== 'users' || blocked) return;
          expect(ids).toContain(first);
          // A row of a later batch: written at once, then left alone by the run.
          await prisma.user.update({
            where: { id: third! },
            data: { mfaSecretEnc: written.later },
          });
          // A row of this batch: the API waits for the batch, then its write wins.
          blocked = prisma.user
            .update({ where: { id: first! }, data: { mfaSecretEnc: written.locked } })
            .then(() => 'written');
          const early = await Promise.race([
            blocked,
            new Promise((resolve) => setTimeout(() => resolve('waiting'), 300)),
          ]);
          waited = early === 'waiting';
        },
      },
    });
    await blocked;
    expect(waited).toBe(true);
    expect(report.clean).toBe(true);
    expect(await userSecrets([first!])).toEqual([written.locked]);
    expect(await userSecrets([third!])).toEqual([written.later]);
  });

  it('is never clean while a value cannot be read, and leaves that value alone', async () => {
    const s = await seed();
    const lost = sealed('mfa', newKey(), 'under a key nobody has');
    await prisma.user.update({ where: { id: s.users[0]! }, data: { mfaSecretEnc: lost } });
    for (const mode of ['dry-run', 'apply', 'check'] as const) {
      const report = await rotation(after, before).run(COLUMNS, { mode, onlyIds: s.ids });
      expect(report.clean).toBe(false);
      expect(report.columns[0]).toMatchObject({ unreadable: 1, unreadableIds: [s.users[0]] });
    }
    expect(await userSecrets([s.users[0]!])).toEqual([lost]);
  });

  it('keeps payout details immutable outside a re-encryption', async () => {
    const s = await seed();
    const id = s.destinations[1]!;
    const otherKey = sealed('payout-details', after['payout-details'], '{}');
    const sameKey = sealed('payout-details', before['payout-details'], '{}');
    const change = (marked: boolean, data: Record<string, string>) =>
      prisma.$transaction(async (tx) => {
        if (marked) await tx.$executeRaw`SELECT set_config('dp.key_rotation', 'on', true)`;
        await tx.payoutDestination.update({ where: { id }, data });
      });
    await expect(change(false, { encryptedDetails: otherKey })).rejects.toThrow(/immutable/);
    await expect(change(true, { encryptedDetails: sameKey })).rejects.toThrow(/another key/);
    await expect(change(true, { encryptedDetails: 'v1.a.b.c' })).rejects.toThrow(/another key/);
    await expect(
      change(true, { encryptedDetails: otherKey, maskedDetails: 'other' }),
    ).rejects.toThrow(/immutable/);
    // The marker ends with its transaction.
    await expect(change(false, { encryptedDetails: otherKey })).rejects.toThrow(/immutable/);
  });
});
