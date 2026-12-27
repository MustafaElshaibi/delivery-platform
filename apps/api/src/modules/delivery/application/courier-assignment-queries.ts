import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

export interface CourierFacts {
  userId: string;
  marketId: string;
  status: 'APPLIED' | 'APPROVED' | 'SUSPENDED' | 'REJECTED';
  city: { nameAr: string; nameEn: string };
}

/** Read-only facts about who carried what, for other modules. */
@Injectable()
export class CourierAssignmentQueries {
  constructor(private readonly prisma: PrismaService) {}

  /** Approved couriers who are available now, by market. Markets without any are absent. */
  async onlineByMarket(): Promise<Map<string, number>> {
    const rows = await this.prisma.courierProfile.groupBy({
      by: ['marketId'],
      where: { status: 'APPROVED', availability: 'AVAILABLE' },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.marketId, r._count._all]));
  }

  /**
   * Whether the courier was ever assigned a delivery of the order: the current one and those who
   * lost it by reassignment or custody transfer. An offer that was only shown does not count.
   */
  async wasAssigned(
    orderId: string,
    courierId: string,
    db: TransactionClient = this.prisma,
  ): Promise<boolean> {
    const assignment = await db.deliveryAssignment.findFirst({
      where: { courierId, delivery: { orderId } },
      select: { id: true },
    });
    return assignment !== null;
  }

  /**
   * How long this courier's offer still has to be answered, in whole seconds by the database
   * clock, or null when it is no longer open (answered, withdrawn, expired or not theirs).
   */
  async openOfferSecondsLeft(
    offerId: string,
    courierId: string,
    db: TransactionClient = this.prisma,
  ): Promise<number | null> {
    const rows = await db.$queryRaw<{ seconds: number }[]>`
      SELECT floor(extract(epoch FROM (expires_at - now())))::int AS seconds
        FROM delivery_offers
       WHERE id = ${offerId}::uuid AND courier_id = ${courierId}::uuid
         AND status = 'PENDING' AND expires_at > now()`;
    const seconds = rows[0]?.seconds ?? 0;
    return seconds > 0 ? seconds : null;
  }

  /**
   * The delivery that handed the order's goods to the customer, if one did, with its courier
   * (null when no platform record names one).
   */
  async handover(
    orderId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ courierId: string | null } | null> {
    return db.delivery.findFirst({
      where: { orderId, status: 'DELIVERED' },
      select: { courierId: true },
    });
  }

  /** City and state of these couriers; an account that never applied is absent. */
  async profiles(ids: readonly string[]): Promise<Map<string, CourierFacts>> {
    const rows = await this.prisma.courierProfile.findMany({
      where: { userId: { in: [...ids] } },
      select: {
        userId: true,
        marketId: true,
        status: true,
        city: { select: { nameAr: true, nameEn: true } },
      },
    });
    return new Map(rows.map((r) => [r.userId, r]));
  }

  /** What a courier carried, newest first: one page below `after`. */
  async carried(
    filter: { courierId?: string; marketId?: string; after?: string; id?: string },
    take: number,
  ) {
    return this.prisma.delivery.findMany({
      where: {
        courierId: filter.courierId ?? { not: null },
        ...(filter.marketId ? { marketId: filter.marketId } : {}),
        id: {
          ...(filter.id ? { equals: filter.id } : {}),
          ...(filter.after ? { lt: filter.after } : {}),
        },
      },
      orderBy: { id: 'desc' },
      take,
      select: {
        id: true,
        orderId: true,
        storeId: true,
        courierId: true,
        status: true,
        createdAt: true,
      },
    });
  }
}
