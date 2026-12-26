import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { CityQueries, MarketQueries, ServiceAreaQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import {
  MerchantQueries,
  type ServedBranch,
  StoreTypeQueries,
} from '../../merchants/merchants.public.js';
import { Money } from '../domain/money.js';
import {
  type BusinessCategory,
  type CandidateRule,
  COMMISSION_SCOPES,
  DELIVERY_FEE_SCOPES,
  findRule,
  type PricingContext,
  type PricingScope,
  scopeIdFor,
  selectRule,
} from '../domain/rule-selection.js';

export interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

interface RuleBase {
  scope: PricingScope;
  scopeId: string;
  validFrom?: Date;
  fixture?: boolean;
  note?: string | null;
}

export interface DeliveryFeeRuleInput extends RuleBase {
  deliveryFeeMinor: string;
  /** Required for ZONE_PAIR (scopeId is the customer's zone), refused otherwise. */
  originAreaId?: string | null;
}

export interface CommissionRuleInput extends RuleBase {
  strategy: 'PERCENTAGE' | 'FIXED';
  rateBps?: number | null;
  fixedMinor?: string | null;
  /** Required for the CATEGORY scope (scopeId is the market), refused otherwise. */
  storeKind?: BusinessCategory | null;
  /** A temporary rate: needs validUntil. */
  promotional?: boolean;
  validUntil?: Date;
}

export interface RuleView {
  id: string;
  kind: 'DELIVERY_FEE' | 'COMMISSION';
  marketId: string;
  scope: PricingScope;
  scopeId: string;
  version: number;
  deliveryFeeMinor?: string;
  strategy?: 'PERCENTAGE' | 'FIXED';
  rateBps?: number | null;
  fixedMinor?: string | null;
  storeKind?: BusinessCategory | null;
  promotional?: boolean;
  originAreaId?: string | null;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  note: string | null;
}

/** The rule an amount was computed from, snapshotted on quotes and orders. */
export interface AppliedDeliveryFee {
  ruleId: string;
  version: number;
  scope: PricingScope;
  fee: Money;
}

export interface AppliedCommission {
  ruleId: string;
  version: number;
  scope: PricingScope;
  strategy: 'PERCENTAGE' | 'FIXED';
  rateBps: number | null;
  fixedMinor: bigint | null;
}

const MAX_BACKDATE_MS = 60_000;

/**
 * Versioned delivery-fee and commission rules (T-PRICING-003, D-011). Values never change after
 * creation (database trigger): a change is a new version; retiring sets valid_until once.
 * Commercial values are not approved: production only uses rules entered by authorised staff,
 * never development fixtures.
 */
@Injectable()
export class PricingRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly areas: ServiceAreaQueries,
    private readonly merchants: MerchantQueries,
    private readonly types: StoreTypeQueries,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Fixtures are illustrative development values; production never creates or uses them. */
  private get allowFixtures(): boolean {
    return this.env.NODE_ENV !== 'production';
  }

  async createDeliveryFeeRule(input: DeliveryFeeRuleInput, actor: Actor): Promise<RuleView> {
    const fee = parseMinor(input.deliveryFeeMinor, 'deliveryFeeMinor');
    const originAreaId = input.originAreaId ?? null;
    if ((input.scope === 'ZONE_PAIR') !== (originAreaId !== null)) {
      throw invalid('originAreaId', 'required for the ZONE_PAIR scope and only there');
    }
    return this.prisma.$transaction(async (tx) => {
      const { marketId, version, validFrom } = await this.prepare(tx, 'pricing_rules', input);
      if (originAreaId) {
        // A branch only serves its own city, so a pair across cities could never apply.
        const origin = await this.areas.get(originAreaId, tx);
        const destination = await this.areas.get(input.scopeId, tx);
        if (!origin || origin.cityId !== destination?.cityId) {
          throw invalid('originAreaId', "must be a zone of the same city as the customer's zone");
        }
      }
      const row = await tx.pricingRule.create({
        data: {
          marketId,
          scope: input.scope,
          scopeId: input.scopeId,
          version,
          originAreaId,
          deliveryFeeMinor: fee,
          validFrom,
          fixture: input.fixture ?? false,
          note: input.note?.trim() || null,
          createdBy: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'pricing.delivery_fee_rule_created', row.id, {
        scope: row.scope,
        scopeId: row.scopeId,
        version,
        originAreaId,
        deliveryFeeMinor: fee.toString(),
        fixture: row.fixture,
      });
      return deliveryView(row);
    });
  }

  async createCommissionRule(input: CommissionRuleInput, actor: Actor): Promise<RuleView> {
    let rateBps: number | null = null;
    let fixedMinor: bigint | null = null;
    if (input.strategy === 'PERCENTAGE') {
      if (!Number.isInteger(input.rateBps) || input.rateBps! < 0 || input.rateBps! > 10_000) {
        throw invalid('rateBps', 'PERCENTAGE needs rateBps 0–10000');
      }
      if (input.fixedMinor != null) throw invalid('fixedMinor', 'not used with PERCENTAGE');
      rateBps = input.rateBps!;
    } else {
      if (input.fixedMinor == null) throw invalid('fixedMinor', 'FIXED needs fixedMinor');
      if (input.rateBps != null) throw invalid('rateBps', 'not used with FIXED');
      fixedMinor = parseMinor(input.fixedMinor, 'fixedMinor');
    }
    const storeKind = input.storeKind ?? null;
    if ((input.scope === 'CATEGORY') !== (storeKind !== null)) {
      throw invalid('storeKind', 'required for the CATEGORY scope and only there');
    }
    const promotional = input.promotional ?? false;
    if (promotional !== (input.validUntil !== undefined)) {
      throw invalid('validUntil', 'a promotion needs an end date; other rules are retired instead');
    }
    return this.prisma.$transaction(async (tx) => {
      // D-068: a category is an active store type (enabled in the market or not yet).
      if (storeKind !== null && (await this.types.byCode(storeKind, tx))?.status !== 'ACTIVE') {
        throw invalid('storeKind', 'not an active store type');
      }
      const { marketId, version, validFrom } = await this.prepare(tx, 'commission_rules', input);
      if (input.validUntil && input.validUntil <= validFrom) {
        throw invalid('validUntil', 'must be after validFrom');
      }
      const row = await tx.commissionRule.create({
        data: {
          marketId,
          scope: input.scope,
          scopeId: input.scopeId,
          version,
          strategy: input.strategy,
          rateBps,
          fixedMinor,
          storeKind,
          promotional,
          validFrom,
          validUntil: input.validUntil ?? null,
          fixture: input.fixture ?? false,
          note: input.note?.trim() || null,
          createdBy: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'pricing.commission_rule_created', row.id, {
        scope: row.scope,
        scopeId: row.scopeId,
        version,
        strategy: row.strategy,
        rateBps,
        fixedMinor: fixedMinor?.toString() ?? null,
        storeKind,
        promotional,
        validUntil: row.validUntil?.toISOString() ?? null,
        fixture: row.fixture,
      });
      return commissionView(row);
    });
  }

  /** Ends a rule's validity now. Idempotent for an already-retired rule (keeps its end). */
  async retire(kind: 'DELIVERY_FEE' | 'COMMISSION', ruleId: string, actor: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      if (kind === 'DELIVERY_FEE') {
        const rule = await tx.pricingRule.findUnique({ where: { id: ruleId } });
        if (!rule) throw ruleNotFound();
        if (rule.validUntil) return deliveryView(rule);
        const end = rule.validFrom > now ? new Date(rule.validFrom.getTime() + 1) : now;
        const row = await tx.pricingRule.update({
          where: { id: ruleId },
          data: { validUntil: end },
        });
        await this.record(tx, actor, 'pricing.delivery_fee_rule_retired', ruleId, {});
        return deliveryView(row);
      }
      const rule = await tx.commissionRule.findUnique({ where: { id: ruleId } });
      if (!rule) throw ruleNotFound();
      // A promotion has its end from the start; retiring ends it early.
      if (rule.validUntil && !(rule.promotional && rule.validUntil > now)) {
        return commissionView(rule);
      }
      const end = rule.validFrom > now ? new Date(rule.validFrom.getTime() + 1) : now;
      const row = await tx.commissionRule.update({
        where: { id: ruleId },
        data: { validUntil: end },
      });
      await this.record(tx, actor, 'pricing.commission_rule_retired', ruleId, {});
      return commissionView(row);
    });
  }

  async list(marketId: string): Promise<RuleView[]> {
    const [fees, commissions] = await Promise.all([
      this.prisma.pricingRule.findMany({
        where: { marketId },
        orderBy: [{ scope: 'asc' }, { scopeId: 'asc' }, { version: 'desc' }],
      }),
      this.prisma.commissionRule.findMany({
        where: { marketId },
        orderBy: [{ scope: 'asc' }, { scopeId: 'asc' }, { version: 'desc' }],
      }),
    ]);
    return [...fees.map(deliveryView), ...commissions.map(commissionView)];
  }

  // ── Resolution (used by quotes and orders) ─────────────────────────────────

  /**
   * Market activation readiness: a current MARKET-scope delivery-fee rule and commission rule
   * (fixtures count only outside production, as in quotes).
   */
  async marketDefaults(
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ deliveryFee: boolean; commission: boolean }> {
    const now = new Date();
    const where = {
      marketId,
      scope: 'MARKET' as const,
      scopeId: marketId,
      validFrom: { lte: now },
      OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      ...(this.allowFixtures ? {} : { fixture: false }),
    };
    const [fees, commissions] = await Promise.all([
      db.pricingRule.count({ where }),
      // A promotion ends: it is not a market default.
      db.commissionRule.count({ where: { ...where, promotional: false } }),
    ]);
    return { deliveryFee: fees > 0, commission: commissions > 0 };
  }

  async resolveDeliveryFee(
    context: PricingContext,
    currency: string,
    at: Date,
    db: TransactionClient = this.prisma,
  ): Promise<AppliedDeliveryFee> {
    const rows = await db.pricingRule.findMany({
      where: { marketId: context.marketId, OR: scopeFilter(context), ...currentAt(at) },
    });
    const rule = selectRule('deliveryFee', rows.map(candidate), context, at, {
      allowFixtures: this.allowFixtures,
    });
    const row = rows.find((r) => r.id === rule.id)!;
    return {
      ruleId: row.id,
      version: row.version,
      scope: row.scope,
      fee: Money.of(row.deliveryFeeMinor, currency, context.marketId),
    };
  }

  /**
   * The fee {@link resolveDeliveryFee} gives each branch at one delivery point, for the store
   * lists (T-PRICING-006): the same rules and precedence, in at most two queries at any size.
   * A branch without a rule is absent.
   */
  async deliveryFees(
    marketId: string,
    branches: readonly ServedBranch[],
  ): Promise<Map<string, bigint>> {
    if (branches.length === 0) return new Map();
    const at = new Date();
    const ids = (of: (b: ServedBranch) => string) => ({ in: [...new Set(branches.map(of))] });
    const rows = await this.prisma.pricingRule.findMany({
      where: {
        marketId,
        OR: [
          { scope: 'STORE', scopeId: ids((b) => b.storeId) },
          { scope: 'MERCHANT', scopeId: ids((b) => b.merchantId) },
          { scope: { in: ['ZONE_PAIR', 'SERVICE_AREA'] }, scopeId: ids((b) => b.serviceAreaId) },
          { scope: 'CITY', scopeId: ids((b) => b.cityId) },
          { scope: 'MARKET', scopeId: marketId },
        ],
        ...currentAt(at),
      },
    });
    const origins = rows.some((r) => r.scope === 'ZONE_PAIR')
      ? await this.areas.zonesOf(
          branches.map((b) => ({ id: b.storeId, cityId: b.cityId, ...b.location })),
        )
      : new Map<string, string>();
    const candidates = rows.map((r) => ({ ...candidate(r), feeMinor: r.deliveryFeeMinor }));
    return new Map(
      branches.flatMap((b) => {
        const context = { ...b, marketId, originAreaId: origins.get(b.storeId) ?? null };
        const rule = findRule(candidates, context, at, { allowFixtures: this.allowFixtures });
        return rule ? [[b.storeId, rule.feeMinor] as const] : [];
      }),
    );
  }

  async resolveCommission(
    context: PricingContext,
    at: Date,
    db: TransactionClient = this.prisma,
  ): Promise<AppliedCommission> {
    const rows = await db.commissionRule.findMany({
      where: { marketId: context.marketId, OR: commissionScopeFilter(context), ...currentAt(at) },
    });
    const rule = selectRule('commission', rows.map(candidate), context, at, {
      allowFixtures: this.allowFixtures,
    });
    const row = rows.find((r) => r.id === rule.id)!;
    return {
      ruleId: row.id,
      version: row.version,
      scope: row.scope,
      strategy: row.strategy,
      rateBps: row.rateBps,
      fixedMinor: row.fixedMinor,
    };
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /** Checks the scope exists, finds its market, and allocates the next version under a lock. */
  private async prepare(
    tx: TransactionClient,
    table: 'pricing_rules' | 'commission_rules',
    input: RuleBase,
  ): Promise<{ marketId: string; version: number; validFrom: Date }> {
    if (input.fixture && !this.allowFixtures) {
      throw new DomainError(
        'RULE_VIOLATION',
        'PRICING_FIXTURE_NOT_ALLOWED',
        'Development fixture rules cannot be created in production.',
      );
    }
    const now = Date.now();
    const validFrom = input.validFrom ?? new Date(now);
    if (validFrom.getTime() < now - MAX_BACKDATE_MS) {
      throw invalid('validFrom', 'cannot start in the past (history must not change)');
    }
    if (table === 'pricing_rules' && input.scope === 'CATEGORY') {
      throw invalid('scope', 'delivery fees are not set by business category');
    }
    const marketId = await this.marketOfScope(tx, input.scope, input.scopeId);
    const storeKind = (input as CommissionRuleInput).storeKind ?? null;
    const originAreaId = (input as DeliveryFeeRuleInput).originAreaId ?? null;
    const lock = `${table}:${input.scope}:${input.scopeId}:${storeKind ?? originAreaId ?? ''}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))`;
    const where = { scope: input.scope, scopeId: input.scopeId };
    const latest =
      table === 'pricing_rules'
        ? await tx.pricingRule.aggregate({
            where: { ...where, originAreaId },
            _max: { version: true },
          })
        : await tx.commissionRule.aggregate({
            where: { ...where, storeKind },
            _max: { version: true },
          });
    return { marketId, version: (latest._max.version ?? 0) + 1, validFrom };
  }

  private async marketOfScope(
    tx: TransactionClient,
    scope: PricingScope,
    scopeId: string,
  ): Promise<string> {
    let marketId: string | null = null;
    switch (scope) {
      case 'STORE':
        marketId = (await this.merchants.storeContext(scopeId, tx))?.marketId ?? null;
        break;
      case 'MERCHANT':
        marketId = await this.merchants.merchantMarket(scopeId, tx);
        break;
      case 'ZONE_PAIR':
      case 'SERVICE_AREA': {
        const area = await this.areas.get(scopeId, tx);
        marketId = area ? ((await this.cities.get(area.cityId, tx))?.marketId ?? null) : null;
        break;
      }
      case 'CITY':
        marketId = (await this.cities.get(scopeId, tx))?.marketId ?? null;
        break;
      case 'CATEGORY':
      case 'MARKET':
        marketId = (await this.markets.get(scopeId, tx))?.id ?? null;
        break;
    }
    if (!marketId) {
      throw new DomainError(
        'NOT_FOUND',
        'PRICING_SCOPE_NOT_FOUND',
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
        resourceType: 'pricing_rule',
        resourceId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

function scopeFilter(context: PricingContext) {
  return DELIVERY_FEE_SCOPES.flatMap((scope) => {
    const scopeId = scopeIdFor(context, scope);
    if (!scopeId) return [];
    const originAreaId = scope === 'ZONE_PAIR' ? context.originAreaId : null;
    return [{ scope, scopeId, originAreaId }];
  });
}

/** Every commission rule that could concern this context (category rules of its category only). */
export function commissionScopeFilter(context: PricingContext) {
  return COMMISSION_SCOPES.flatMap((scope) => {
    const scopeId = scopeIdFor(context, scope);
    if (!scopeId) return [];
    return [{ scope, scopeId, storeKind: scope === 'CATEGORY' ? context.storeKind : null }];
  });
}

function currentAt(at: Date) {
  return {
    validFrom: { lte: at },
    AND: [{ OR: [{ validUntil: null }, { validUntil: { gt: at } }] }],
  };
}

function candidate(row: {
  id: string;
  scope: PricingScope;
  scopeId: string;
  version: number;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  storeKind?: BusinessCategory | null;
  promotional?: boolean;
  originAreaId?: string | null;
}): CandidateRule {
  return {
    id: row.id,
    scope: row.scope,
    scopeId: row.scopeId,
    version: row.version,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    fixture: row.fixture,
    storeKind: row.storeKind ?? null,
    promotional: row.promotional ?? false,
    originAreaId: row.originAreaId ?? null,
  };
}

function deliveryView(row: {
  id: string;
  marketId: string;
  scope: PricingScope;
  scopeId: string;
  version: number;
  originAreaId: string | null;
  deliveryFeeMinor: bigint;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  note: string | null;
}): RuleView {
  return {
    id: row.id,
    kind: 'DELIVERY_FEE',
    marketId: row.marketId,
    scope: row.scope,
    scopeId: row.scopeId,
    version: row.version,
    originAreaId: row.originAreaId,
    deliveryFeeMinor: row.deliveryFeeMinor.toString(),
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    fixture: row.fixture,
    note: row.note,
  };
}

export function commissionView(row: {
  id: string;
  marketId: string;
  scope: PricingScope;
  scopeId: string;
  version: number;
  strategy: 'PERCENTAGE' | 'FIXED';
  rateBps: number | null;
  fixedMinor: bigint | null;
  storeKind: BusinessCategory | null;
  promotional: boolean;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  note: string | null;
}): RuleView {
  return {
    id: row.id,
    kind: 'COMMISSION',
    marketId: row.marketId,
    scope: row.scope,
    scopeId: row.scopeId,
    version: row.version,
    strategy: row.strategy,
    rateBps: row.rateBps,
    fixedMinor: row.fixedMinor?.toString() ?? null,
    storeKind: row.storeKind,
    promotional: row.promotional,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    fixture: row.fixture,
    note: row.note,
  };
}

function parseMinor(value: string, field: string): bigint {
  if (!/^[0-9]{1,16}$/.test(value)) throw invalid(field, 'digits only (minor units)');
  const minor = BigInt(value);
  if (minor > 10n ** 15n) throw invalid(field, 'at most 10^15');
  return minor;
}

function invalid(field: string, issue: string): DomainError {
  return new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Some fields are not valid.', [
    { field, issue },
  ]);
}

const ruleNotFound = () =>
  new DomainError('NOT_FOUND', 'PRICING_RULE_NOT_FOUND', 'This pricing rule does not exist.');
