import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import { POLICIES } from '../domain/policy-registry.js';
import { PolicyResolver } from './policy-resolver.js';
import { insertPolicyRevision } from './policy-revision.writer.js';

/** D-037, approved for Aden: weekly, Saturday 00:00 local, built an hour later, no minimum. */
export const ADEN_SCHEDULE = {
  frequency: 'WEEKLY',
  weekday: 6,
  cutoffLocalTime: '00:00',
  timeZone: 'Asia/Aden',
  generationDelayMinutes: 60,
} as const;
export const ADEN_CURRENCY = 'YER';
/** D-074l: stores are paid 3 days after the week closes. No waiting time is approved for couriers. */
export const ADEN_MERCHANT_WAIT_DAYS = 3;

const KEYS = ['settlement.merchant_schedule', 'settlement.courier_schedule'] as const;
const REASON = 'D-037: approved Aden schedule (weekly, Saturday 00:00, Asia/Aden, 60 min delay)';

export interface ScheduleOutcome {
  key: (typeof KEYS)[number];
  /** `kept`: somebody already set this schedule, here or for the platform; nothing was changed. */
  outcome: 'written' | 'would-write' | 'kept';
  /** A kept merchant schedule without the approved waiting time; somebody has to add it. */
  waitMissing?: true;
}

const refused = (issue: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'SETTLEMENT_SCHEDULE_NOT_APPROVED',
    `The approved schedule (D-037) is for Aden only: ${issue}.`,
  );

/**
 * Sets D-037's schedule for one named market, for an operator running a command (never at start
 * or in a migration). It only ever adds the first revision: any earlier setting of the schedule,
 * including a removed or a scheduled one, is left alone.
 */
@Injectable()
export class ApprovedSettlementSchedules {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly audit: AuditLogService,
    private readonly policies: PolicyResolver,
  ) {}

  async set(marketCode: string, options: { apply: boolean }): Promise<ScheduleOutcome[]> {
    const marketId = await this.adenMarket(marketCode);
    return this.prisma.$transaction(async (tx) => {
      const outcomes: ScheduleOutcome[] = [];
      for (const key of KEYS) {
        const existing = await tx.policyRevision.count({
          where: { key, OR: [{ scope: 'PLATFORM' }, { scope: 'MARKET', subjectId: marketId }] },
        });
        if (existing > 0) {
          const current =
            key === 'settlement.merchant_schedule'
              ? await this.policies.get(key, { marketId }, tx)
              : null;
          const waitMissing =
            key === 'settlement.merchant_schedule' && current?.payoutWaitDays === undefined;
          outcomes.push({ key, outcome: 'kept', ...(waitMissing ? { waitMissing: true } : {}) });
          continue;
        }
        if (!options.apply) {
          outcomes.push({ key, outcome: 'would-write' });
          continue;
        }
        const value = POLICIES[key].schema.parse(
          key === 'settlement.merchant_schedule'
            ? { ...ADEN_SCHEDULE, payoutWaitDays: ADEN_MERCHANT_WAIT_DAYS }
            : ADEN_SCHEDULE,
        );
        // A change made meanwhile takes revision 1 first; the unique key then fails this one.
        await insertPolicyRevision(
          tx,
          key,
          { scope: 'MARKET', subjectId: marketId, column: 'market_id' },
          {
            revision: 1,
            value,
            reason: REASON,
            createdBy: null,
            effectiveFrom: null,
            cancelsRevision: null,
          },
        );
        await this.audit.record(
          {
            actorType: 'SYSTEM',
            action: 'policy.changed',
            resourceType: 'policy',
            resourceId: null,
            metadata: {
              key,
              scope: 'MARKET',
              subjectId: marketId,
              revision: 1,
              previous: null,
              value,
              reason: REASON,
              source: 'command:settlement-schedule',
            },
          },
          tx,
        );
        outcomes.push({ key, outcome: 'written' });
      }
      return outcomes;
    });
  }

  /** The market's id, if the approved case fits it: YER, and every one of its cities on Aden time. */
  private async adenMarket(code: string): Promise<string> {
    const market = (await this.markets.list()).find((m) => m.code === code);
    if (!market) {
      throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', `There is no market "${code}".`);
    }
    if (market.currencyCode !== ADEN_CURRENCY) {
      throw refused(`market ${code} uses ${market.currencyCode}, not ${ADEN_CURRENCY}`);
    }
    const cityIds = (await this.cities.list())
      .filter((c) => c.marketId === market.id)
      .map((c) => c.id);
    if (cityIds.length === 0) throw refused(`market ${code} has no city, so no time zone`);
    const zones = new Set((await this.cities.timezones(cityIds)).values());
    const other = [...zones].filter((zone) => zone !== ADEN_SCHEDULE.timeZone);
    if (other.length > 0) throw refused(`market ${code} has a city in ${other.join(', ')}`);
    return market.id;
  }
}
