import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { FileQueries } from '../../files/files.public.js';
import { PublicStores } from '../../merchants/merchants.public.js';
import { BANNER_ORDER } from './banner-admin.service.js';

/** A banner as the customer home shows it. */
export interface PublicBannerView {
  id: string;
  imageUrl: string;
  altAr: string;
  altEn: string;
  link: {
    type: 'STORE' | 'STORE_TYPE';
    storeId: string | null;
    storeTypeCode: string | null;
  } | null;
}

/**
 * The banners a customer at a point sees (T-CONTENT-001): of the one market serving the point,
 * running now by the server's clock, in order. A banner whose link leads nowhere at that address
 * (the store or every store of the type hidden, closed, not delivering there, or the type switched
 * off) is left out. Nothing about the customer is recorded.
 */
@Injectable()
export class PublicBanners {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: PublicStores,
    private readonly files: FileQueries,
  ) {}

  async near(
    point: { lat: number; lng: number },
    marketId?: string,
    now: Date = new Date(),
  ): Promise<PublicBannerView[]> {
    const market = await this.stores.marketAt(point, marketId);
    if (!market) return [];
    const rows = await this.prisma.banner.findMany({
      where: {
        marketId: market.marketId,
        enabled: true,
        removedAt: null,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      orderBy: BANNER_ORDER,
    });
    if (rows.length === 0) return [];
    const available = await this.stores.availableAmong(market, point, {
      storeIds: rows.flatMap((r) => (r.storeId ? [r.storeId] : [])),
      kinds: rows.flatMap((r) => (r.storeTypeCode ? [r.storeTypeCode] : [])),
    });
    const images = await this.files.publicFiles(
      'HOME_BANNER',
      rows.map((r) => r.imageFileId),
    );
    return rows.flatMap((r) => {
      const image = images.get(r.imageFileId);
      if (!image) return [];
      if (r.storeId && !available.storeIds.has(r.storeId)) return [];
      if (r.storeTypeCode && !available.kinds.has(r.storeTypeCode)) return [];
      const link =
        r.storeId || r.storeTypeCode
          ? {
              type: r.storeId ? ('STORE' as const) : ('STORE_TYPE' as const),
              storeId: r.storeId,
              storeTypeCode: r.storeTypeCode,
            }
          : null;
      return [{ id: r.id, imageUrl: image.url, altAr: r.altAr, altEn: r.altEn, link }];
    });
  }
}
