import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { ServiceAreaQueries } from '../../geo/geo.public.js';
import { StoreService, type StoreView } from './store.service.js';

/** What customers may see of a branch (no internal settings such as modes or stock policy). */
export interface PublicStoreView {
  id: string;
  name: string;
  nameAr: string | null;
  kind: 'RESTAURANT' | 'GROCERY';
  addressText: string;
  location: { lat: number; lng: number };
  timezone: string;
  currency: { code: string; exponent: number };
  prepTimeMinutes: number;
  minimumOrderMinor: string | null;
  hours: { dayOfWeek: number; opens: string; closes: string }[];
  openNow: { open: boolean; reason: string };
}

export const storeNotVisible = () =>
  new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'This store is not available.');

/**
 * Public browse (T-CATALOG-004). Visible branches: merchant ACTIVE and branch ACTIVE (a paused,
 * closed or suspended branch is hidden). Coverage (engineering rule, recorded in
 * docs/open-decisions.md): a customer point sees the branches of every city with an active
 * service area covering it. No radius is invented; distance pricing needs D-020.
 */
@Injectable()
export class PublicStores {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: StoreService,
    private readonly areas: ServiceAreaQueries,
  ) {}

  async near(
    point: { lat: number; lng: number },
    filter: { kind?: 'RESTAURANT' | 'GROCERY'; q?: string } = {},
  ): Promise<PublicStoreView[]> {
    const cityIds = await this.areas.citiesCovering(point);
    if (cityIds.length === 0) return [];
    const q = filter.q?.trim();
    const rows = await this.prisma.store.findMany({
      where: {
        cityId: { in: cityIds },
        status: 'ACTIVE',
        merchant: { status: 'ACTIVE' },
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { nameAr: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      select: { id: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    const views = await Promise.all(rows.map((r) => this.stores.view(r.id)));
    return views.map(toPublic);
  }

  async get(storeId: string): Promise<PublicStoreView> {
    const visible = await this.prisma.store.findFirst({
      where: { id: storeId, status: 'ACTIVE', merchant: { status: 'ACTIVE' } },
      select: { id: true },
    });
    if (!visible) throw storeNotVisible();
    return toPublic(await this.stores.view(storeId));
  }

  async isVisible(storeId: string): Promise<boolean> {
    const n = await this.prisma.store.count({
      where: { id: storeId, status: 'ACTIVE', merchant: { status: 'ACTIVE' } },
    });
    return n === 1;
  }
}

function toPublic(s: StoreView): PublicStoreView {
  return {
    id: s.id,
    name: s.name,
    nameAr: s.nameAr,
    kind: s.kind,
    addressText: s.addressText,
    location: s.location,
    timezone: s.timezone,
    currency: s.currency,
    prepTimeMinutes: s.prepTimeMinutes,
    minimumOrderMinor: s.minimumOrderMinor,
    hours: s.hours,
    openNow: s.openNow,
  };
}
