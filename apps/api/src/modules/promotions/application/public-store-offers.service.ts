import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PublicStores, storeNotVisible } from '../../merchants/merchants.public.js';

/**
 * What a customer is told about a branch's running offers: their names, nothing about money, who
 * pays or how much is left. Offers only some customers get (first order) or with nothing left are
 * not announced.
 */
@Injectable()
export class PublicStoreOffers {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: PublicStores,
  ) {}

  async list(storeId: string): Promise<{ id: string; name: string; nameAr: string | null }[]> {
    if (!(await this.stores.isVisible(storeId))) throw storeNotVisible();
    const now = new Date();
    const rows = await this.prisma.promotion.findMany({
      where: {
        fundedBy: 'MERCHANT',
        storeId,
        status: 'ACTIVE',
        firstOrderOnly: false,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      orderBy: { id: 'desc' },
    });
    return rows
      .filter((r) => r.budgetMinor === null || r.reservedMinor + r.spentMinor < r.budgetMinor)
      .map((r) => ({ id: r.id, name: r.name, nameAr: r.nameAr }));
  }
}
