import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { PinoLogger } from 'nestjs-pino';
import { parseEnv } from '../../src/config/env.js';
import { CustomersWorkerModule } from '../../src/modules/customers/customers-worker.module.js';
import { RecipientMarkets } from '../../src/modules/identity/identity.public.js';
import { VerificationCodeSender } from '../../src/modules/identity/infrastructure/verification-code.sender.js';
import { MessageRouter } from '../../src/modules/communications/application/message-router.js';
import { VerificationReadinessCheck } from '../../src/modules/communications/application/verification-readiness.check.js';
import type {
  DeliveryOutcome,
  OutboundCode,
  OutboundMessage,
  ProviderAdapter,
} from '../../src/modules/communications/domain/delivery.js';
import { MarketQueries } from '../../src/modules/geo/geo.public.js';
import { ConfigModule } from '../../src/config/config.module.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { LoggingModule } from '../../src/platform/logging/logging.module.js';
import { PlatformModule } from '../../src/platform/platform.module.js';
import { WorkerModule } from '../../src/worker.module.js';

/** A scripted provider: records the codes it was handed and answers as told. */
class FakeAdapter implements ProviderAdapter {
  readonly channels = ['SMS'] as const;
  readonly codes: string[] = [];

  constructor(
    readonly key: string,
    private readonly answer: DeliveryOutcome | 'HANG' | 'THROW',
    readonly developmentOnly = false,
  ) {}

  send(message: OutboundCode) {
    this.codes.push(message.code);
    if (this.answer === 'HANG') return new Promise<never>(() => undefined);
    if (this.answer === 'THROW') return Promise.reject(new Error(`boom ${message.code}`));
    return Promise.resolve({ outcome: this.answer });
  }
}

describe('Communication provider routing (real PostgreSQL)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const logger = { warn: () => undefined } as unknown as PinoLogger;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    prisma = moduleRef.get(PrismaService);
  });

  // Routes are global configuration: leave none behind for the other suites.
  const clear = async () => {
    await prisma.messageProvider.deleteMany();
    await prisma.messageOperator.deleteMany();
  };
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await moduleRef.close();
  });

  async function routes(...entries: Array<[adapter: string, country: string | null]>) {
    for (const [priority, [adapter, country]] of entries.entries()) {
      await prisma.messageProvider.create({
        data: {
          code: adapter,
          adapter,
          enabled: true,
          routes: { create: { channel: 'SMS', country, priority } },
        },
      });
    }
  }

  const router = (
    adapters: ProviderAdapter[],
    nodeEnv = 'test',
    markets: Pick<MarketQueries, 'inCountry'> = new MarketQueries(prisma),
  ) =>
    new MessageRouter(
      prisma,
      { ...parseEnv(process.env), NODE_ENV: nodeEnv, OTP_PROVIDER: 'disabled' } as never,
      adapters,
      logger,
      markets as MarketQueries,
      50,
    );

  const message = (): OutboundCode => ({
    referenceId: randomUUID(),
    channel: 'SMS',
    target: '+967771234567',
    purpose: 'VERIFY_PHONE',
    code: '123456',
  });

  const attempts = (referenceId: string) =>
    prisma.messageDeliveryAttempt.findMany({ where: { referenceId }, orderBy: { id: 'asc' } });

  it('falls back with the same code after a refusal', async () => {
    const first = new FakeAdapter('first', 'REJECTED');
    const second = new FakeAdapter('second', 'RETRYABLE');
    const third = new FakeAdapter('third', 'ACCEPTED');
    await routes(['first', null], ['second', null], ['third', null]);
    const sent = message();
    await expect(router([first, second, third]).send(sent)).resolves.toBe('SENT');
    expect([...first.codes, ...second.codes, ...third.codes]).toEqual([
      '123456',
      '123456',
      '123456',
    ]);
    expect((await attempts(sent.referenceId)).map((a) => a.outcome)).toEqual([
      'REJECTED',
      'RETRYABLE',
      'ACCEPTED',
    ]);
  });

  it.each(['HANG', 'THROW'] as const)('records %s as unknown and stops', async (answer) => {
    const first = new FakeAdapter('first', answer);
    const second = new FakeAdapter('second', 'ACCEPTED');
    await routes(['first', null], ['second', null]);
    const sent = message();
    await expect(router([first, second]).send(sent)).resolves.toBe('UNKNOWN');
    expect(second.codes).toHaveLength(0);
    const [row] = await attempts(sent.referenceId);
    expect(row?.outcome).toBe('UNKNOWN');
    expect(JSON.stringify(row)).not.toContain('123456');
  });

  it('fails without throwing when every provider refuses or none is configured', async () => {
    await expect(router([]).send(message())).resolves.toBe('FAILED');
    await routes(['first', null]);
    await expect(router([new FakeAdapter('first', 'REJECTED')]).send(message())).resolves.toBe(
      'FAILED',
    );
  });

  it("uses the destination country's chain", async () => {
    const other = new FakeAdapter('other', 'ACCEPTED');
    const yemen = new FakeAdapter('yemen', 'ACCEPTED');
    await routes(['other', null], ['yemen', 'YE']);
    await router([other, yemen]).send(message());
    expect(other.codes).toHaveLength(0);
    expect(yemen.codes).toHaveLength(1);
  });

  it("falls back inside the operator's own chain with one code, ahead of the country", async () => {
    const country = new FakeAdapter('country', 'ACCEPTED');
    const first = new FakeAdapter('first', 'REJECTED');
    const second = new FakeAdapter('second', 'ACCEPTED');
    await routes(['country', 'YE']);
    const operator = await prisma.messageOperator.create({
      data: { country: 'YE', code: 'op-a', prefixes: ['77'] },
    });
    for (const [priority, adapter] of ['first', 'second'].entries()) {
      await prisma.messageProvider.create({
        data: {
          code: adapter,
          adapter,
          enabled: true,
          routes: { create: { channel: 'SMS', operatorId: operator.id, priority } },
        },
      });
    }
    const sent = message();
    await expect(router([country, first, second]).send(sent)).resolves.toBe('SENT');
    expect([...first.codes, ...second.codes]).toEqual(['123456', '123456']);
    expect(country.codes).toHaveLength(0);
    expect((await attempts(sent.referenceId)).map((a) => a.providerCode)).toEqual([
      'first',
      'second',
    ]);

    // Another operator's number takes the country chain.
    await router([country, first, second]).send({ ...message(), target: '+967731234567' });
    expect(country.codes).toHaveLength(1);
  });

  it("uses a market chain only while it is the country's single market", async () => {
    const country = new FakeAdapter('country', 'ACCEPTED');
    const market = new FakeAdapter('market', 'ACCEPTED');
    await routes(['country', 'YE']);
    const { id: marketId } = await prisma.market.create({
      data: {
        code: `route-${randomUUID().slice(0, 8)}`,
        name: 'Routing',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
      },
    });
    await prisma.messageProvider.create({
      data: {
        code: 'market',
        adapter: 'market',
        enabled: true,
        routes: { create: { channel: 'SMS', marketId, priority: 0 } },
      },
    });
    const send = (ids: string[]) =>
      router([country, market], 'test', { inCountry: () => Promise.resolve(ids) }).send(message());
    await send([marketId]);
    expect([market.codes.length, country.codes.length]).toEqual([1, 0]);
    await send([marketId, randomUUID()]);
    expect([market.codes.length, country.codes.length]).toEqual([1, 1]);
  });

  describe('a country with several markets', () => {
    const newMarket = async (countryCode: string, status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE') =>
      (
        await prisma.market.create({
          data: {
            code: `route-${randomUUID().slice(0, 8)}`,
            name: 'Routing',
            currencyCode: 'YER',
            countryCode,
            cashRoundingMinor: 100n,
            status,
          },
        })
      ).id;

    /** Country chain plus one chain per market; returns the adapters and the market ids. */
    async function world() {
      const [north, south, inactive, foreign] = [
        await newMarket('YE'),
        await newMarket('YE'),
        await newMarket('YE', 'INACTIVE'),
        await newMarket('SA'),
      ];
      const adapters = ['country', 'north', 'south', 'inactive', 'foreign'].map(
        (key) => new FakeAdapter(key, 'ACCEPTED'),
      );
      await routes(['country', 'YE']);
      for (const [adapter, marketId] of [
        ['north', north],
        ['south', south],
        ['inactive', inactive],
        ['foreign', foreign],
      ] as const) {
        await prisma.messageProvider.create({
          data: {
            code: adapter,
            adapter,
            enabled: true,
            routes: { create: { channel: 'SMS', marketId, priority: 0 } },
          },
        });
      }
      const used = () => adapters.filter((a) => a.codes.length > 0).map((a) => a.key);
      const reset = () => adapters.forEach((a) => a.codes.splice(0));
      return { north, south, inactive, foreign, adapters, used, reset };
    }

    it('uses the chain of the market the caller names, and the country chain otherwise', async () => {
      const w = await world();
      const chosen = async (marketId: string | undefined) => {
        w.reset();
        await router(w.adapters).send({ ...message(), marketId });
        return w.used();
      };
      expect(await chosen(w.north)).toEqual(['north']);
      expect(await chosen(w.south)).toEqual(['south']);
      expect(await chosen(undefined)).toEqual(['country']);
      expect(await chosen(randomUUID())).toEqual(['country']);
      expect(await chosen(w.inactive)).toEqual(['country']);
      expect(await chosen(w.foreign)).toEqual(['country']);
    });

    it("routes a code by the customer's default address, or the market sent with the event", async () => {
      const w = await world();
      const wiring = await Test.createTestingModule({
        imports: [
          ConfigModule,
          LoggingModule.forService('worker'),
          PlatformModule,
          CustomersWorkerModule,
        ],
      }).compile();
      await wiring.init();
      const sent: OutboundMessage[] = [];
      const sender = new VerificationCodeSender(
        prisma,
        { register: () => undefined } as never,
        {
          dispatch: (m: OutboundMessage) => {
            sent.push(m);
            return router(w.adapters).dispatch(m);
          },
        } as never,
        wiring.get(RecipientMarkets, { strict: false }),
        parseEnv(process.env),
      );
      const user = await prisma.user.create({
        data: { email: `route-${randomUUID()}@example.test`, passwordHash: 'x', displayName: 'T' },
      });
      const address = (marketId: string, isDefault: boolean) =>
        prisma.address.create({
          data: {
            userId: user.id,
            label: 'Home',
            details: 'Near the market',
            latitude: 12.78,
            longitude: 45.03,
            marketId,
            isDefault,
          },
        });
      const code = async (extra: object = {}) => {
        const { id } = await prisma.verificationChallenge.create({
          data: {
            userId: user.id,
            purpose: 'PASSWORD_RESET',
            channel: 'SMS',
            target: '+967771234567',
            expiresAt: new Date(Date.now() + 60_000),
          },
        });
        w.reset();
        await sender.handle({ payload: { challengeId: id, ...extra } } as never);
        return w.used();
      };
      try {
        expect(await code()).toEqual(['country']); // no address yet
        await address(w.north, false);
        expect(await code()).toEqual(['country']); // not the default one
        await address(w.south, true);
        expect(await code()).toEqual(['south']);
        expect(await code({ marketId: w.north })).toEqual(['north']);
        expect(sent).toHaveLength(4);
      } finally {
        await prisma.address.deleteMany({ where: { userId: user.id } });
        await prisma.verificationChallenge.deleteMany({ where: { userId: user.id } });
        await prisma.user.delete({ where: { id: user.id } });
        await wiring.close();
      }
    });
  });

  it('falls back from WhatsApp to SMS with the one code', async () => {
    const whatsapp = new (class extends FakeAdapter {
      override readonly channels = ['WHATSAPP'] as never;
    })('whatsapp', 'REJECTED');
    const sms = new FakeAdapter('twilio', 'ACCEPTED');
    await routes(['whatsapp', null], ['twilio', null]);
    await expect(router([whatsapp, sms]).send(message())).resolves.toBe('SENT');
    expect(whatsapp.codes).toHaveLength(1);
    expect(sms.codes).toEqual(whatsapp.codes);
  });

  it('does not count a WhatsApp-only chain as a way to verify a market', async () => {
    const whatsapp = { key: 'whatsapp', channels: ['WHATSAPP'], developmentOnly: false };
    const sms = { key: 'twilio', channels: ['SMS'], developmentOnly: false };
    const ready = async () => {
      const check = new VerificationReadinessCheck(
        { register: () => undefined } as never,
        {
          get: () => Promise.resolve({ countryCode: 'YE' }),
          inCountry: () => Promise.resolve([]),
        } as never,
        parseEnv(process.env),
        [whatsapp, sms] as never,
      );
      const [result] = await check.check(randomUUID(), prisma as never);
      return result?.ok;
    };
    await routes(['whatsapp', 'YE']);
    await expect(ready()).resolves.toBe(false);
    await routes(['twilio', null]);
    // The country chain replaces the default one, and it has no SMS provider.
    await expect(ready()).resolves.toBe(false);
    await prisma.messageProvider.deleteMany({ where: { adapter: 'whatsapp' } });
    await expect(ready()).resolves.toBe(true);
  });

  it('never uses a development adapter in production', async () => {
    const dev = new FakeAdapter('dev', 'ACCEPTED', true);
    await routes(['dev', null]);
    await expect(router([dev], 'production').send(message())).resolves.toBe('FAILED');
    // The administrator's test send names a provider and skips the chain: same rule.
    const named = { code: 'dev', adapter: 'dev', encryptedCredentials: null };
    await expect(
      router([dev], 'production').sendThrough(named, message()),
    ).resolves.toBeUndefined();
    expect(dev.codes).toHaveLength(0);
  });

  it.each(['FAILED', 'UNKNOWN'] as const)(
    'ends a challenge as %s without throwing, and a redelivery keeps its code',
    async (result) => {
      let sends = 0;
      const sender = new VerificationCodeSender(
        prisma,
        { register: () => undefined } as never,
        { dispatch: () => Promise.resolve((sends++, { result, retryable: false })) } as never,
        new RecipientMarkets(),
        parseEnv(process.env),
      );
      const user = await prisma.user.create({
        data: { email: `route-${randomUUID()}@example.test`, passwordHash: 'x', displayName: 'T' },
      });
      const { id } = await prisma.verificationChallenge.create({
        data: {
          userId: user.id,
          purpose: 'VERIFY_EMAIL',
          channel: 'EMAIL',
          target: user.email as string,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const event = { payload: { challengeId: id } } as never;
      const read = () => prisma.verificationChallenge.findUniqueOrThrow({ where: { id } });
      await sender.handle(event);
      const first = await read();
      await sender.handle(event);
      expect(sends).toBe(1);
      expect(first.sendStatus).toBe(result);
      expect((await read()).codeHash).toBe(first.codeHash);
      await prisma.verificationChallenge.delete({ where: { id } });
      await prisma.user.delete({ where: { id: user.id } });
    },
  );

  it('enforces the route and attempt guards in the database', async () => {
    const provider = await prisma.messageProvider.create({
      data: { code: 'dup', adapter: 'dev', routes: { create: { channel: 'SMS', priority: 0 } } },
    });
    const add = (data: { priority: number; country?: string }) =>
      prisma.messageRoute.create({ data: { providerId: provider.id, channel: 'SMS', ...data } });
    await expect(add({ priority: 1 })).rejects.toThrow(/unique|message_routes_default_key/i);
    await expect(add({ priority: 1, country: 'ye' })).rejects.toThrow(
      /message_routes_country_check/,
    );
    await expect(add({ priority: -1, country: 'SA' })).rejects.toThrow(
      /message_routes_priority_check/,
    );
    await router([]).send(message());
    await expect(
      prisma.messageDeliveryAttempt.updateMany({ data: { outcome: 'ACCEPTED' } }),
    ).rejects.toThrow(/permission denied/i);
  });
});
