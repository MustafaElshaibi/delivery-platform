import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';

export interface CourierRating {
  average: number;
  count: number;
}

/** What customers gave couriers, for staff who may read reviews (`reviews.read`). */
@Injectable()
export class CourierRatings {
  constructor(private readonly prisma: PrismaService) {}

  /** Visible reviews written in the period; couriers without one are absent. */
  async ofPeriod(
    courierIds: readonly string[],
    from: Date,
    to: Date,
    storeIds?: readonly string[],
  ): Promise<Map<string, CourierRating>> {
    if (courierIds.length === 0) return new Map();
    const rows = await this.prisma.review.groupBy({
      by: ['courierId'],
      where: {
        courierId: { in: [...courierIds] },
        courierRating: { not: null },
        hiddenAt: null,
        createdAt: { gte: from, lt: to },
        ...(storeIds ? { storeId: { in: [...storeIds] } } : {}),
      },
      _avg: { courierRating: true },
      _count: { _all: true },
    });
    return new Map(
      rows.map((r) => [
        r.courierId!,
        { average: Math.round(r._avg.courierRating! * 10) / 10, count: r._count._all },
      ]),
    );
  }
}
