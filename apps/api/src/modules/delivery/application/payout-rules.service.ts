import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  CityQueries,
  MarketQueries,
  MarketReadiness,
  ServiceAreaQueries,
} from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { PAYOUT_MAX_MINOR, type PayoutScope, type PayoutStrategy } from '../domain/payout-rules.js';
import { PayoutResolver } from './payout-resolver.js';

export interface PayoutRuleInput {
  scope: PayoutScope;
  scopeId: string;
  strategy: PayoutStrategy;
  baseMinor: string;
  perKmMinor?: string | null;
  validFrom?: Date;
  fixture?: boolean;
  note?: string | null;
}

export interface PayoutRuleView {
  id: string;
  marketId: string;
  scope: PayoutScope;
  scopeId: string;
  version: number;
  strategy: PayoutStrategy;
  baseMinor: string;
  perKmMinor: string | null;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  note: string | null;
  createdAt: Date;
}

/** What a payout rule can be set for in one market: the market, its cities and their zones. */
export interface PayoutScopeOptions {
  marketId: string;
  marketName: string;
  currency: string;
  currencyExponent: number;
  cities: { id: string; code: string; nameEn: string; nameAr: string }[];
  areas: { id: string; name: string; cityId: string; active: boolean }[];
}

interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

const MAX_BACKDATE_MS = 60_000;

/**
 * Courier payout rules (T-DELIVERY-010, D-011), entered by Finance in the dashboard: no amount is
 * approved or hardcoded. Values never change after creation (database trigger): a change is a new
 * version, allocated under an advisory lock; retiring sets valid_until once. Every change is
 * audited. Also contributes the market-activation check "a current market payout rule exists".
 */
@Injectable()
export class PayoutRulesService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly areas: ServiceAreaQueries,
    private readonly readiness: MarketReadiness,
    private readonly resolver: PayoutResolver,
  ) {}

  onModuleInit(): void {
    this.readiness.register({
      check: async (marketId, db) => {
        const ok = await this.hasMarketDefault(marketId, db);
        return [
          {
            key: 'courierPayout',
            ok,
            message: ok
              ? 'A default courier payout rule applies'
              : 'Finance must add a current market courier payout rule (D-011)',
          },
        ];
      },
    });
  }

  async create(input: PayoutRuleInput, actor: Actor): Promise<PayoutRuleView> {
    const baseMinor = parseMinor(input.baseMinor, 'baseMinor');
    let perKmMinor: bigint | null = null;
    if (input.strategy === 'BASE_PLUS_DISTANCE') {
      if (input.perKmMinor == null) throw invalid('perKmMinor', 'BASE_PLUS_DISTANCE needs it');
      perKmMinor = parseMinor(input.perKmMinor, 'perKmMinor');
    } else if (input.perKmMinor != null) {
      throw invalid('perKmMinor', 'not used with FIXED');
    }
    if (input.fixture && !this.resolver.allowFixtures) {
      throw new DomainError(
        'RULE_VIOLATION',
        'PAYOUT_FIXTURE_NOT_ALLOWED',
        'Development fixture rules cannot be created in production.',
      );
    }
    const now = Date.now();
    const validFrom = input.validFrom ?? new Date(now);
    if (validFrom.getTime() < now - MAX_BACKDATE_MS) {
      throw invalid('validFrom', 'cannot start in the past (history must not change)');
    }
    return this.prisma.$transaction(async (tx) => {
      const marketId = await this.marketOfScope(tx, input.scope, input.scopeId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`courier_payout_rules:${input.scope}:${input.scopeId}`}))`;
      const latest = await tx.courierPayoutRule.aggregate({
        where: { scope: input.scope, scopeId: input.scopeId },
        _max: { version: true },
      });
      const version = (latest._max.version ?? 0) + 1;
      const row = await tx.courierPayoutRule.create({
        data: {
          marketId,
          scope: input.scope,
          scopeId: input.scopeId,
          version,
          strategy: input.strategy,
          baseMinor,
          perKmMinor,
          validFrom,
          fixture: input.fixture ?? false,
          note: input.note?.trim() || null,
          createdBy: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'delivery.payout_rule_created', row.id, {
        scope: row.scope,
        scopeId: row.scopeId,
        version,
        strategy: row.strategy,
        baseMinor: baseMinor.toString(),
        perKmMinor: perKmMinor?.toString() ?? null,
        fixture: row.fixture,
      });
      return view(row);
    });
  }

  /** Ends a rule's validity now. Idempotent for an already-retired rule (keeps its end). */
  async retire(ruleId: string, actor: Actor): Promise<PayoutRuleView> {
    return this.prisma.$transaction(async (tx) => {
      const rule = await tx.courierPayoutRule.findUnique({ where: { id: ruleId } });
      if (!rule) {
        throw new DomainError(
          'NOT_FOUND',
          'PAYOUT_RULE_NOT_FOUND',
          'This courier payout rule does not exist.',
        );
      }
      if (rule.validUntil) return view(rule);
      const now = new Date();
      // An active market always keeps a market-wide rule (as for activation): ending the last one
      // would stop every offer there. A new version replaces it instead.
      if (rule.scope === 'MARKET' && (await this.markets.get(rule.marketId, tx))?.active) {
        const others = await tx.courierPayoutRule.count({
          where: {
            id: { not: rule.id },
            marketId: rule.marketId,
            scope: 'MARKET',
            scopeId: rule.marketId,
            validFrom: { lte: now },
            OR: [{ validUntil: null }, { validUntil: { gt: now } }],
            ...(this.resolver.allowFixtures ? {} : { fixture: false }),
          },
        });
        if (others === 0) {
          throw new DomainError(
            'CONFLICT',
            'PAYOUT_MARKET_RULE_REQUIRED',
            'An active market needs a market-wide pay rule. Save a new version instead of ending it.',
          );
        }
      }
      const end = rule.validFrom > now ? new Date(rule.validFrom.getTime() + 1) : now;
      const row = await tx.courierPayoutRule.update({
        where: { id: ruleId },
        data: { validUntil: end },
      });
      await this.record(tx, actor, 'delivery.payout_rule_retired', ruleId, {});
      return view(row);
    });
  }

  async list(marketId: string): Promise<PayoutRuleView[]> {
    const rows = await this.prisma.courierPayoutRule.findMany({
      where: { marketId },
      orderBy: [{ scope: 'asc' }, { scopeId: 'asc' }, { version: 'desc' }],
    });
    return rows.map(view);
  }

  /** The market, cities and zones a Finance user may set pay for (no geo.manage needed). */
  async scopeOptions(marketId: string): Promise<PayoutScopeOptions> {
    const market = await this.markets.get(marketId);
    if (!market) {
      throw new DomainError(
        'NOT_FOUND',
        'PAYOUT_SCOPE_NOT_FOUND',
        'The rule scope does not exist.',
        [{ field: 'marketId', issue: 'no market with this id' }],
      );
    }
    const name = (await this.markets.list()).find((m) => m.id === marketId)?.name ?? market.code;
    const cities = (await this.cities.list())
      .filter((c) => c.marketId === marketId)
      .map(({ id, code, nameEn, nameAr }) => ({ id, code, nameEn, nameAr }));
    const areas = await this.areas.listInCities(cities.map((c) => c.id));
    return {
      marketId,
      marketName: name,
      currency: market.currencyCode,
      currencyExponent: market.currencyExponent,
      cities,
      areas,
    };
  }

  /** A current MARKET-scope rule (fixtures count only outside production, as in dispatch). */
  async hasMarketDefault(marketId: string, db: TransactionClient = this.prisma): Promise<boolean> {
    const now = new Date();
    const count = await db.courierPayoutRule.count({
      where: {
        marketId,
        scope: 'MARKET',
        scopeId: marketId,
        validFrom: { lte: now },
        OR: [{ validUntil: null }, { validUntil: { gt: now } }],
        ...(this.resolver.allowFixtures ? {} : { fixture: false }),
      },
    });
    return count > 0;
  }

  async marketOfScope(tx: TransactionClient, scope: PayoutScope, scopeId: string): Promise<string> {
    let marketId: string | null = null;
    switch (scope) {
      case 'SERVICE_AREA': {
        const area = await this.areas.get(scopeId, tx);
        marketId = area ? ((await this.cities.get(area.cityId, tx))?.marketId ?? null) : null;
        break;
      }
      case 'CITY':
        marketId = (await this.cities.get(scopeId, tx))?.marketId ?? null;
        break;
      case 'MARKET':
        marketId = (await this.markets.get(scopeId, tx))?.id ?? null;
        break;
    }
    if (!marketId) {
      throw new DomainError(
        'NOT_FOUND',
        'PAYOUT_SCOPE_NOT_FOUND',
        'The rule scope does not exist.',
        [{ field: 'scopeId', issue: `no ${scope} with this id (or it has no market)` }],
      );
    }
    return marketId;
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType: 'courier_payout_rule',
        resourceId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

function view(row: {
  id: string;
  marketId: string;
  /** The database refuses COURIER on payout rules (CHECK); only addition rates have it. */
  scope: PayoutScope | 'COURIER';
  scopeId: string;
  version: number;
  strategy: PayoutStrategy;
  baseMinor: bigint;
  perKmMinor: bigint | null;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  note: string | null;
  createdAt: Date;
}): PayoutRuleView {
  return {
    id: row.id,
    marketId: row.marketId,
    scope: row.scope as PayoutScope,
    scopeId: row.scopeId,
    version: row.version,
    strategy: row.strategy,
    baseMinor: row.baseMinor.toString(),
    perKmMinor: row.perKmMinor?.toString() ?? null,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    fixture: row.fixture,
    note: row.note,
    createdAt: row.createdAt,
  };
}

function parseMinor(value: string, field: string): bigint {
  if (!/^[0-9]{1,16}$/.test(value)) throw invalid(field, 'digits only (minor units)');
  const minor = BigInt(value);
  if (minor > PAYOUT_MAX_MINOR) throw invalid(field, 'at most 10^15');
  return minor;
}

function invalid(field: string, issue: string): DomainError {
  return new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Some fields are not valid.', [
    { field, issue },
  ]);
}
