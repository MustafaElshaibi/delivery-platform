import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { StaffWorkRegistry } from '../../../platform/staff-work/staff-work.registry.js';
import { Permission } from '../../identity/identity.public.js';

/** Store applications waiting for a decision, for the console's overview (T-WEB-018). */
@Injectable()
export class MerchantsStaffWork implements OnModuleInit {
  constructor(
    private readonly registry: StaffWorkRegistry,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'STORE_APPLICATIONS',
      permission: Permission.MERCHANTS_MANAGE,
      count: async () => ({
        count: await this.prisma.merchantApplication.count({ where: { outcome: null } }),
      }),
    });
  }
}
