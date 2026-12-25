import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { keysetScan } from '../../../common/pagination/keyset-scan.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import { AccountDirectory, AccountQueries } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { ACTIVE_STATUSES } from '../domain/delivery-state.js';
import { CashExposureService } from './cash-exposure.service.js';
import { OrderParties } from '../../ordering/ordering.public.js';

export const DIRECTORY_PAGE = 25;
const RECENT = 10;

export interface CourierDirectoryFilter {
  q?: string;
  marketId?: string;
  cityId?: string;
  status?: 'APPLIED' | 'APPROVED' | 'SUSPENDED' | 'REJECTED';
  kind?: 'PLATFORM' | 'MERCHANT';
  /** Online = approved and available. */
  online?: boolean;
  /** The account is suspended (the courier's own suspension is `status`). */
  suspended?: boolean;
  /** Cash exposure above the effective limit (never true without a limit). */
  cashOverLimit?: boolean;
  cursor?: string;
  limit?: number;
}

type ProfileWhere = NonNullable<
  NonNullable<Parameters<PrismaService['courierProfile']['findMany']>[0]>['where']
>;

const ONLINE = { status: 'APPROVED', availability: 'AVAILABLE' } as const;

/** Who the courier works for (D-014). */
const employment = (
  p: { kind: 'PLATFORM' | 'MERCHANT'; employerMerchantId: string | null },
  names: ReadonlyMap<string, string>,
) => ({
  kind: p.kind,
  employerMerchantId: p.employerMerchantId,
  employerName: p.employerMerchantId ? (names.get(p.employerMerchantId) ?? '') : null,
});

/**
 * The staff directory of couriers (T-WEB-006). Read-only. Lists carry masked contact details;
 * opening a profile shows the phone and is audited (D-023). The cash position is not repeated
 * here: the console reads it from the courier cash view (CashExposureService).
 */
@Injectable()
export class CourierDirectoryService {
  constructor(
    private readonly orderRefs: OrderParties,
    private readonly prisma: PrismaService,
    private readonly accounts: AccountDirectory,
    private readonly contacts: AccountQueries,
    private readonly cities: CityQueries,
    private readonly markets: MarketQueries,
    private readonly merchants: MerchantQueries,
    private readonly exposure: CashExposureService,
    private readonly policies: PolicyResolver,
    private readonly audit: AuditLogService,
  ) {}

  async options() {
    const [markets, cities] = await Promise.all([this.markets.list(), this.cities.list()]);
    return {
      markets: markets.map((m) => ({ id: m.id, code: m.code, name: m.name })),
      cities,
    };
  }

  async list(filter: CourierDirectoryFilter) {
    this.accounts.assertSearch(filter.q);
    const profiles: ProfileWhere = {
      AND: [
        filter.marketId ? { marketId: filter.marketId } : {},
        filter.cityId ? { cityId: filter.cityId } : {},
        filter.status ? { status: filter.status } : {},
        filter.kind ? { kind: filter.kind } : {},
        filter.online === undefined ? {} : filter.online ? ONLINE : { NOT: ONLINE },
      ],
    };
    const account = { q: filter.q, suspended: filter.suspended };
    // A text search pages the accounts (indexed); otherwise the courier profiles are paged.
    const byAccount = Boolean(filter.q?.trim());
    const profileIds = async (where: ProfileWhere, take?: number) => {
      const rows = await this.prisma.courierProfile.findMany({
        where: { AND: [profiles, where] },
        orderBy: { userId: 'desc' },
        take,
        select: { userId: true },
      });
      return rows.map((r) => r.userId);
    };
    const page = await keysetScan({
      after: filter.cursor,
      limit: filter.limit ?? DIRECTORY_PAGE,
      next: (after, take) =>
        byAccount
          ? this.accounts.page(account, after, take)
          : profileIds(after ? { userId: { lt: after } } : {}, take),
      keep: async (ids) => {
        const kept = byAccount
          ? new Set(await profileIds({ userId: { in: ids } }))
          : filter.suspended === undefined
            ? new Set(ids)
            : await this.accounts.matching(ids, account);
        if (filter.cashOverLimit === undefined || kept.size === 0) return kept;
        return this.byCashLimit([...kept], filter.cashOverLimit);
      },
    });

    const rows = await this.prisma.courierProfile.findMany({
      where: { userId: { in: page.ids } },
      include: { city: { select: { nameAr: true, nameEn: true } } },
      orderBy: { userId: 'desc' },
    });
    const summaries = await this.accounts.summaries(page.ids);
    const employers = await this.merchants.merchantNames(
      rows.flatMap((p) => p.employerMerchantId ?? []),
    );
    return {
      items: rows.map((p) => ({
        courierId: p.userId,
        displayName: summaries.get(p.userId)?.displayName ?? '',
        phoneMasked: summaries.get(p.userId)?.phoneMasked ?? null,
        accountSuspended: summaries.get(p.userId)?.suspended ?? false,
        marketId: p.marketId,
        cityId: p.cityId,
        cityNameAr: p.city.nameAr,
        cityNameEn: p.city.nameEn,
        status: p.status,
        online: p.status === 'APPROVED' && p.availability === 'AVAILABLE',
        vehicleType: p.vehicleType,
        createdAt: p.createdAt,
        ...employment(p, employers),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async profile(courierId: string, actor: { userId: string; requestId: string | null }) {
    const profile = await this.prisma.courierProfile.findUnique({
      where: { userId: courierId },
      include: { city: { select: { nameAr: true, nameEn: true } }, location: true },
    });
    if (!profile) {
      throw new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.');
    }
    const [contact, suspended, active, recent, incidents] = await Promise.all([
      this.contacts.contact(courierId),
      this.accounts.matching([courierId], { suspended: true }),
      this.prisma.delivery.findFirst({
        where: { courierId, status: { in: [...ACTIVE_STATUSES] } },
      }),
      this.prisma.delivery.findMany({
        where: { courierId },
        orderBy: { id: 'desc' },
        take: RECENT,
      }),
      this.prisma.deliveryIncident.findMany({
        where: { OR: [{ reportedBy: courierId }, { delivery: { courierId } }] },
        include: { delivery: { select: { orderId: true } } },
        orderBy: { createdAt: 'desc' },
        take: RECENT,
      }),
    ]);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.userId,
      action: 'courier.profile_viewed',
      resourceType: 'courier',
      resourceId: courierId,
      requestId: actor.requestId,
    });
    const names = await this.merchants.storeNames(
      [...recent, ...(active ? [active] : [])].map((d) => d.storeId),
    );
    const employers = await this.merchants.merchantNames(
      profile.employerMerchantId ? [profile.employerMerchantId] : [],
    );
    const numbers = await this.orderRefs.numbers([
      ...[...recent, ...(active ? [active] : [])].map((d) => d.orderId),
      ...incidents.map((i) => i.delivery.orderId),
    ]);
    const delivery = (d: (typeof recent)[number]) => ({
      deliveryId: d.id,
      orderId: d.orderId,
      orderNumber: numbers.get(d.orderId) ?? '',
      status: d.status,
      storeName: names.get(d.storeId) ?? '',
      createdAt: d.createdAt,
    });
    return {
      courierId,
      displayName: contact?.displayName ?? '',
      phone: contact?.phone ?? null,
      accountSuspended: suspended.has(courierId),
      marketId: profile.marketId,
      cityId: profile.cityId,
      cityNameAr: profile.city.nameAr,
      cityNameEn: profile.city.nameEn,
      status: profile.status,
      statusReason: profile.statusReason,
      online: profile.status === 'APPROVED' && profile.availability === 'AVAILABLE',
      vehicleType: profile.vehicleType,
      lastLocationAt: profile.location?.recordedAt ?? null,
      createdAt: profile.createdAt,
      ...employment(profile, employers),
      currentDelivery: active ? delivery(active) : null,
      recentDeliveries: recent.map(delivery),
      incidents: incidents.map((i) => ({
        incidentId: i.id,
        orderId: i.delivery.orderId,
        orderNumber: numbers.get(i.delivery.orderId) ?? '',
        cause: i.cause,
        status: i.status,
        resolution: i.resolution,
        responsibleParty: i.responsibleParty,
        createdAt: i.createdAt,
      })),
    };
  }

  /** The same exposure and limit as assignment and the Finance view (D-012). */
  private async byCashLimit(ids: string[], over: boolean): Promise<Set<string>> {
    const rows = await this.prisma.courierProfile.findMany({
      where: { userId: { in: ids } },
      select: { userId: true, marketId: true },
    });
    const kept = new Set<string>();
    // One courier at a time: the directory must not exhaust the connection pool.
    for (const { userId, marketId } of rows) {
      const limit = await this.policies.resolve('courier.cash_limit', {
        marketId,
        courierId: userId,
      });
      const exceeded = limit.value
        ? (await this.exposure.of(userId, marketId)).exposureMinor >
          BigInt(limit.value.limit.amountMinor)
        : false;
      if (exceeded === over) kept.add(userId);
    }
    return kept;
  }
}
