import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { StaffWorkRegistry } from '../../../platform/staff-work/staff-work.registry.js';
import { Permission } from '../../identity/identity.public.js';

/** Tickets that wait for the support team, for the console's overview (T-WEB-018). */
@Injectable()
export class SupportStaffWork implements OnModuleInit {
  constructor(
    private readonly registry: StaffWorkRegistry,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const { prisma } = this;
    this.registry.register(
      {
        key: 'TICKETS_UNASSIGNED',
        permission: Permission.SUPPORT_MANAGE,
        count: async () => {
          const where = { status: 'OPEN' as const, assigneeId: null };
          return {
            count: await prisma.supportTicket.count({ where }),
            urgent: await prisma.supportTicket.count({ where: { ...where, priority: 'URGENT' } }),
          };
        },
      },
      {
        // Not the ones waiting for the requester's answer.
        key: 'TICKETS_MINE',
        permission: Permission.SUPPORT_MANAGE,
        count: async (userId) => {
          const where = {
            status: { in: ['OPEN' as const, 'IN_PROGRESS' as const] },
            assigneeId: userId,
          };
          return {
            count: await prisma.supportTicket.count({ where }),
            urgent: await prisma.supportTicket.count({ where: { ...where, priority: 'URGENT' } }),
          };
        },
      },
    );
  }
}
