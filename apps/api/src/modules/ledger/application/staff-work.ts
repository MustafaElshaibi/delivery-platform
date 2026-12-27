import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { StaffWorkRegistry } from '../../../platform/staff-work/staff-work.registry.js';
import { Permission } from '../../identity/identity.public.js';

/** Ledger adjustments waiting for a second person, for the console's overview (T-WEB-018). */
@Injectable()
export class LedgerStaffWork implements OnModuleInit {
  constructor(
    private readonly registry: StaffWorkRegistry,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'ADJUSTMENTS',
      permission: Permission.LEDGER_ADJUSTMENTS_APPROVE,
      count: async (userId) => ({
        // Expired ones are closed by a job; until then nobody can approve them.
        count: await this.prisma.ledgerAdjustment.count({
          where: {
            status: 'PROPOSED',
            proposedBy: { not: userId },
            expiresAt: { gte: new Date() },
          },
        }),
      }),
    });
  }
}
