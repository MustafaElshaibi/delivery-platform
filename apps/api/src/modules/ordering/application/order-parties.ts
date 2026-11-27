import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';

/** Who an order concerns: its customer and its store (for routing notifications). */
export interface OrderPartiesView {
  orderId: string;
  customerId: string;
  storeId: string;
}

/** Read-only: realtime routing needs the customer of an order the event does not name. */
@Injectable()
export class OrderParties {
  constructor(private readonly prisma: PrismaService) {}

  async of(orderId: string): Promise<OrderPartiesView | null> {
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, customerId: true, storeId: true },
    });
    return o ? { orderId: o.id, customerId: o.customerId, storeId: o.storeId } : null;
  }
}
