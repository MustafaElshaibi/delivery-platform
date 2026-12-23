import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { CityQueries, GeoDirectory, MarketQueries } from '../../geo/geo.public.js';
import { MerchantQueries, StoreTypeQueries } from '../../merchants/merchants.public.js';
import {
  type BusinessCategory,
  COMMISSION_SCOPES,
  type PricingContext,
  type PricingScope,
  scopeIdFor,
} from '../domain/rule-selection.js';
import { commissionScopeFilter, commissionView, type RuleView } from './pricing-rules.service.js';

/** SHADOWED: valid now, but another rule of the same level wins. */
export type RuleState = 'CURRENT' | 'SHADOWED' | 'SCHEDULED' | 'ENDED';

export interface CommissionLevel {
  scope: PricingScope;
  scopeId: string;
  /** This level supplies the branch's commission now. */
  applies: boolean;
  rules: (RuleView & { state: RuleState })[];
}

export interface EffectiveCommission {
  storeId: string;
  storeKind: BusinessCategory;
  merchantId: string;
  marketId: string;
  serviceAreaId: string | null;
  /** Null: no commission is configured, so the branch cannot be quoted. */
  effective: RuleView | null;
  /** Most specific first. */
  levels: CommissionLevel[];
  /** Delivery areas of the branch's city whose own rule replaces the city, category or market. */
  areaOverrides: { serviceAreaId: string; name: string; rule: RuleView }[];
}

export interface PricingScopeOptions {
  marketId: string;
  marketName: string;
  currency: string;
  currencyExponent: number;
  cities: { id: string; nameEn: string; nameAr: string }[];
  areas: { id: string; name: string; cityId: string }[];
  merchants: { id: string; name: string }[];
  stores: { id: string; name: string; merchantName: string; cityId: string }[];
  /** Every store type, for CATEGORY rules and their names (D-068). */
  storeTypes: { code: string; name: string; nameAr: string; status: string }[];
}

/** Read side of commission rules for Finance (T-PRICING-004): which rule applies, and why. */
@Injectable()
export class CommissionInspectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly geo: GeoDirectory,
    private readonly merchants: MerchantQueries,
    private readonly types: StoreTypeQueries,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async scopes(marketId: string): Promise<PricingScopeOptions> {
    const market = await this.markets.get(marketId);
    if (!market) {
      throw new DomainError('NOT_FOUND', 'PRICING_SCOPE_NOT_FOUND', 'The market does not exist.');
    }
    const [cities, areas, merchants, stores] = await Promise.all([
      this.cities.list(),
      this.geo.serviceAreas(),
      this.merchants.merchantDirectory(),
      this.merchants.storeDirectory(),
    ]);
    const mine = <T extends { marketId: string | null }>(rows: T[]) =>
      rows.filter((r) => r.marketId === marketId);
    const storeTypes = await this.types.list();
    return {
      storeTypes,
      marketId,
      marketName: (await this.markets.list()).find((m) => m.id === marketId)?.name ?? market.code,
      currency: market.currencyCode,
      currencyExponent: market.currencyExponent,
      cities: mine(cities).map(({ id, nameEn, nameAr }) => ({ id, nameEn, nameAr })),
      areas: mine(areas).map(({ id, name, cityId }) => ({ id, name, cityId })),
      merchants: mine(merchants).map(({ id, name }) => ({ id, name })),
      stores: mine(stores).map(({ id, name, merchantName, cityId }) => ({
        id,
        name,
        merchantName,
        cityId,
      })),
    };
  }

  async effective(
    storeId: string,
    serviceAreaId: string | null,
    at = new Date(),
  ): Promise<EffectiveCommission> {
    const store = await this.merchants.storeContext(storeId);
    if (!store) {
      throw new DomainError('NOT_FOUND', 'PRICING_SCOPE_NOT_FOUND', 'The branch does not exist.');
    }
    const cityAreas = (await this.geo.serviceAreas()).filter((a) => a.cityId === store.cityId);
    if (serviceAreaId && !cityAreas.some((a) => a.id === serviceAreaId)) {
      throw new DomainError(
        'NOT_FOUND',
        'PRICING_SCOPE_NOT_FOUND',
        'This delivery area is not in the city of the branch.',
      );
    }
    const context: PricingContext = {
      storeId,
      merchantId: store.merchantId,
      serviceAreaId,
      cityId: store.cityId,
      marketId: store.marketId,
      storeKind: store.kind,
    };
    const allowFixtures = this.env.NODE_ENV !== 'production';
    const rows = await this.prisma.commissionRule.findMany({
      where: {
        marketId: store.marketId,
        OR: [
          ...commissionScopeFilter(context),
          { scope: 'SERVICE_AREA', scopeId: { in: cityAreas.map((a) => a.id) } },
        ],
        ...(allowFixtures ? {} : { fixture: false }),
      },
      // Promotions first, then the newest version: the order selection uses.
      orderBy: [{ promotional: 'desc' }, { version: 'desc' }],
    });
    const isValid = (r: (typeof rows)[number]) =>
      r.validFrom <= at && (r.validUntil === null || r.validUntil > at);

    let effective: RuleView | null = null;
    const levels: CommissionLevel[] = [];
    for (const scope of COMMISSION_SCOPES) {
      const scopeId = scopeIdFor(context, scope);
      if (!scopeId) continue;
      const own = rows.filter((r) => r.scope === scope && r.scopeId === scopeId);
      const winner = own.find(isValid);
      const applies = effective === null && winner !== undefined;
      if (applies) effective = commissionView(winner);
      levels.push({
        scope,
        scopeId,
        applies,
        rules: [...own]
          .sort((a, b) => b.version - a.version)
          .map((r) => ({
            ...commissionView(r),
            state:
              r === winner
                ? 'CURRENT'
                : isValid(r)
                  ? 'SHADOWED'
                  : r.validFrom > at
                    ? 'SCHEDULED'
                    : 'ENDED',
          })),
      });
    }
    const areaOverrides = cityAreas.flatMap((area) => {
      const rule = rows.find(
        (r) => r.scope === 'SERVICE_AREA' && r.scopeId === area.id && isValid(r),
      );
      return rule ? [{ serviceAreaId: area.id, name: area.name, rule: commissionView(rule) }] : [];
    });
    return {
      storeId,
      storeKind: store.kind,
      merchantId: store.merchantId,
      marketId: store.marketId,
      serviceAreaId,
      effective,
      levels,
      areaOverrides,
    };
  }
}
