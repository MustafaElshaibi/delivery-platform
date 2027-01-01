import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { StaffWorkRegistry } from '../../../platform/staff-work/staff-work.registry.js';
import { Permission } from '../../identity/identity.public.js';
import { lateOrderCount } from './late-orders.js';
import { waitingOrderCount } from './waiting-orders.js';

/** Orders staff should look at now, for the console's overview (T-WEB-018). */
@Injectable()
export class OrderingStaffWork implements OnModuleInit {
  constructor(
    private readonly registry: StaffWorkRegistry,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'ORDERS_UNANSWERED',
      permission: Permission.ORDERS_READ,
      count: () => waitingOrderCount(this.prisma),
    });
    this.registry.register({
      key: 'ORDERS_LATE',
      permission: Permission.ORDERS_READ,
      count: async () => ({ count: await lateOrderCount(this.prisma) }),
    });
  }
}
