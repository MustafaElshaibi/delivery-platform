import type { INestApplication } from '@nestjs/common';
import { ApprovedSettlementSchedules } from '../../src/modules/configuration/application/approved-settlement-schedules.js';
import { PolicyResolver } from '../../src/modules/configuration/configuration.public.js';
import { CityQueries, MarketQueries } from '../../src/modules/geo/geo.public.js';
import {
  latestCutoff,
  latestDueCutoff,
  wallTime,
} from '../../src/modules/settlement/domain/schedule.js';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

const KEYS = ['settlement.courier_schedule', 'settlement.merchant_schedule'];
const DAY = 86_400_000;

/** T-SETTLEMENT-007 (schedule part): the command that sets D-037's approved Aden schedule. */
describe('Approved Aden settlement schedule (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let command: ApprovedSettlementSchedules;

  const newMarket = async (currency = 'YER') => {
    const geo = await world.geography(ops, currency);
    const { code } = await prisma.market.findUniqueOrThrow({ where: { id: geo.marketId } });
    return { ...geo, code };
  };
  const revisions = (marketId: string) =>
    prisma.policyRevision.findMany({
      where: { subjectId: marketId, key: { in: KEYS } },
      orderBy: { key: 'asc' },
    });
  const audits = async (marketId: string) =>
    prisma.auditLog.count({
      where: {
        actorType: 'SYSTEM',
        action: 'policy.changed',
        metadata: { path: ['subjectId'], equals: marketId },
      },
    });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    command = new ApprovedSettlementSchedules(
      prisma,
      app.get(MarketQueries),
      app.get(CityQueries),
      app.get(AuditLogService),
      app.get(PolicyResolver),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('a dry run writes nothing; apply writes once; a second run changes nothing', async () => {
    const market = await newMarket();
    const dry = await command.set(market.code, { apply: false });
    expect(dry.map((o) => o.outcome)).toEqual(['would-write', 'would-write']);
    expect(await revisions(market.marketId)).toEqual([]);
    expect(await audits(market.marketId)).toBe(0);

    const applied = await command.set(market.code, { apply: true });
    expect(applied.map((o) => o.outcome)).toEqual(['written', 'written']);
    const written = await revisions(market.marketId);
    expect(written.map((r) => [r.key, r.scope, r.revision, r.createdBy])).toEqual(
      KEYS.map((key) => [key, 'MARKET', 1, null]),
    );
    const d037 = {
      frequency: 'WEEKLY',
      weekday: 6,
      cutoffLocalTime: '00:00',
      timeZone: 'Asia/Aden',
      generationDelayMinutes: 60,
    };
    // Courier first. D-074l: only stores wait, 3 days.
    expect(written.map((r) => r.value)).toEqual([d037, { ...d037, payoutWaitDays: 3 }]);
    expect(await audits(market.marketId)).toBe(2);

    const again = await command.set(market.code, { apply: true });
    expect(again.map((o) => o.outcome)).toEqual(['kept', 'kept']);
    expect(await revisions(market.marketId)).toEqual(written);
    expect(await audits(market.marketId)).toBe(2);
  });

  it('keeps a schedule somebody set and writes only the missing one', async () => {
    const market = await newMarket();
    const finance = await world.staff('FINANCE');
    const own = { frequency: 'MANUAL', cutoffLocalTime: '12:00', timeZone: 'Asia/Aden' };
    await world
      .http()
      .put(
        `/api/v1/admin/policies/settlement.merchant_schedule/scopes/MARKET?subjectId=${market.marketId}`,
      )
      .set(finance)
      .send({
        value: { ...own, generationDelayMinutes: 0 },
        reason: 'Finance chose',
        expectedRevision: 0,
      })
      .expect(200);

    const outcomes = await command.set(market.code, { apply: true });
    expect(outcomes).toEqual([
      // Kept as Finance set it; the command only says the waiting time is missing.
      { key: 'settlement.merchant_schedule', outcome: 'kept', waitMissing: true },
      { key: 'settlement.courier_schedule', outcome: 'written' },
    ]);
    const rows = await revisions(market.marketId);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.key === 'settlement.merchant_schedule')?.value).toMatchObject(own);
  });

  it('refuses another currency, another time zone and an unknown market', async () => {
    const riyal = await newMarket('SAR');
    await expect(command.set(riyal.code, { apply: true })).rejects.toMatchObject({
      code: 'SETTLEMENT_SCHEDULE_NOT_APPROVED',
    });
    const elsewhere = await newMarket();
    await prisma.city.update({
      where: { id: elsewhere.cityId },
      data: { timezone: 'Asia/Riyadh' },
    });
    await expect(command.set(elsewhere.code, { apply: true })).rejects.toMatchObject({
      code: 'SETTLEMENT_SCHEDULE_NOT_APPROVED',
    });
    await expect(command.set('no-such-market', { apply: true })).rejects.toMatchObject({
      code: 'MARKET_NOT_FOUND',
    });
    expect(await revisions(riyal.marketId)).toEqual([]);
    expect(await revisions(elsewhere.marketId)).toEqual([]);
  });

  it('the scheduler’s first period ends Saturday 00:00 in Aden and covers Saturday to Friday', async () => {
    const market = await newMarket();
    const before = new Date();
    await command.set(market.code, { apply: true });
    for (const key of ['settlement.merchant_schedule', 'settlement.courier_schedule'] as const) {
      const timeline = await app.get(PolicyResolver).timeline(key, { marketId: market.marketId });
      // Nothing from before the schedule existed; then exactly one cutoff per week.
      expect(latestDueCutoff(timeline, before)).toBeNull();
      const due = latestDueCutoff(timeline, new Date(before.getTime() + 8 * DAY));
      const cutoff = due!.cutoffAt;
      const local = new Date(wallTime(cutoff.getTime(), 'Asia/Aden'));
      expect([local.getUTCDay(), local.getUTCHours(), local.getUTCMinutes()]).toEqual([6, 0, 0]);
      const start = latestCutoff(timeline[0]!.value!, new Date(cutoff.getTime() - 1))!;
      expect(cutoff.getTime() - start.getTime()).toBe(7 * DAY);
      expect(new Date(wallTime(start.getTime(), 'Asia/Aden')).getUTCDay()).toBe(6);
      expect(new Date(wallTime(cutoff.getTime() - 1, 'Asia/Aden')).getUTCDay()).toBe(5);
      // Built 60 minutes after the cutoff, not before.
      const early = latestDueCutoff(timeline, new Date(cutoff.getTime() + 59 * 60_000));
      expect(early?.cutoffAt.getTime()).not.toBe(cutoff.getTime());
    }
  });
});
