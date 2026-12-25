import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import { localDate } from '../../payments/payments.public.js';

export interface OwnChangeView {
  /** The most Finance lets a courier declare; null when the market has not set it. */
  maximumMinor: string | null;
  currency: string;
  currencyExponent: number;
  /** The local day of the market the declaration belongs to. */
  businessDate: string;
  declaredMinor: string | null;
  declaredAt: Date | null;
}

const rule = (code: string, message: string) => new DomainError('RULE_VIOLATION', code, message);

/**
 * A platform courier's own change money (D-074f, T-PAY-CASH-005): declared, never verified, and
 * never platform cash: it enters no limit and no books and never blocks going on duty. Only
 * platform couriers: a merchant courier's money is their merchant's matter (D-012, D-014). Off
 * until Finance sets `courier.own_change` for the market.
 */
@Injectable()
export class OwnChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
  ) {}

  /** What the courier app shows, or null when there is nothing to ask. */
  async mine(courierId: string): Promise<OwnChangeView | null> {
    const context = await this.context(courierId);
    if (!context || context.kind !== 'PLATFORM' || context.view.maximumMinor === null) return null;
    return context.view;
  }

  /** For Finance: today's declaration, even if the policy has been removed since. */
  async ofCourier(courierId: string): Promise<OwnChangeView | null> {
    const context = await this.context(courierId);
    if (!context) {
      throw new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.');
    }
    return context.kind === 'PLATFORM' ? context.view : null;
  }

  async declare(courierId: string, amountMinor: string): Promise<OwnChangeView> {
    const context = await this.context(courierId);
    if (!context) {
      throw new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.');
    }
    if (context.kind !== 'PLATFORM') {
      throw rule('OWN_CHANGE_PLATFORM_ONLY', 'Only platform couriers declare their change.');
    }
    const maximum = context.view.maximumMinor;
    if (maximum === null) {
      throw rule('OWN_CHANGE_NOT_ENABLED', 'Declaring change is not used here.');
    }
    const amount = BigInt(amountMinor);
    if (amount > BigInt(maximum)) {
      throw new DomainError(
        'RULE_VIOLATION',
        'OWN_CHANGE_TOO_HIGH',
        'This is more than the change you may declare.',
        [{ field: 'amountMinor', issue: `at most ${maximum}` }],
      );
    }
    const row = await this.prisma.courierOwnChangeDeclaration.create({
      data: {
        courierId,
        marketId: context.marketId,
        currency: context.view.currency,
        amountMinor: amount,
        businessDate: new Date(`${context.view.businessDate}T00:00:00Z`),
        timezone: context.timezone,
      },
    });
    return { ...context.view, declaredMinor: amountMinor, declaredAt: row.createdAt };
  }

  private async context(courierId: string) {
    const profile = await this.prisma.courierProfile.findUnique({
      where: { userId: courierId },
      select: { marketId: true, cityId: true, kind: true },
    });
    if (!profile) return null;
    const market = await this.markets.get(profile.marketId);
    if (!market) return null;
    const timezone = (await this.cities.timezones([profile.cityId])).get(profile.cityId) ?? 'UTC';
    const clock = await this.prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const businessDate = localDate(clock[0]!.now, timezone);
    const policy = await this.policies.get('courier.own_change', { marketId: profile.marketId });
    const latest = await this.prisma.courierOwnChangeDeclaration.findFirst({
      where: {
        courierId,
        marketId: profile.marketId,
        businessDate: new Date(`${businessDate}T00:00:00Z`),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const view: OwnChangeView = {
      maximumMinor:
        policy && policy.maximum.currency === market.currencyCode
          ? policy.maximum.amountMinor
          : null,
      currency: market.currencyCode,
      currencyExponent: market.currencyExponent,
      businessDate,
      declaredMinor: latest?.amountMinor.toString() ?? null,
      declaredAt: latest?.createdAt ?? null,
    };
    return { kind: profile.kind, marketId: profile.marketId, timezone, view };
  }
}
