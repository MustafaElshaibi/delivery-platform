import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

/** Who a ticket's notifications go to: the account, in the application it was opened from. */
export interface TicketRequesterView {
  userId: string;
  app: 'CUSTOMER_APP' | 'COURIER_APP' | 'MERCHANT_WEB' | 'ADMIN_WEB';
}

/** Read-only, for notifications. */
@Injectable()
export class TicketParties {
  constructor(private readonly prisma: PrismaService) {}

  async of(
    ticketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<TicketRequesterView | null> {
    const t = await db.supportTicket.findUnique({
      where: { id: ticketId },
      select: { requesterId: true, requesterApp: true },
    });
    return t?.requesterId && t.requesterApp ? { userId: t.requesterId, app: t.requesterApp } : null;
  }
}
