import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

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
}
