import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { StaffWorkRegistry } from '../../../platform/staff-work/staff-work.registry.js';
import { Permission } from '../../identity/identity.public.js';
import { ACTIVE_STATUSES } from '../domain/delivery-state.js';

/** Couriers and deliveries that wait for staff, for the console's overview (T-WEB-018). */
@Injectable()
export class DeliveryStaffWork implements OnModuleInit {
  constructor(
    private readonly registry: StaffWorkRegistry,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const { prisma } = this;
    this.registry.register(
      {
        key: 'DELIVERIES_NO_COURIER',
        permission: Permission.DELIVERIES_MANAGE,
        count: async () => ({
          count: await prisma.delivery.count({
            where: { escalatedAt: { not: null }, status: { in: ['SEARCHING', 'PENDING'] } },
          }),
        }),
      },
      {
        // Only the locked ones: every other delivery under way also waits for its code, normally.
        key: 'DELIVERIES_CODE_LOCKED',
        permission: Permission.DELIVERIES_MANAGE,
        count: async () => ({
          count: await prisma.deliveryConfirmation.count({
            where: { status: 'LOCKED', delivery: { status: { in: [...ACTIVE_STATUSES] } } },
          }),
        }),
      },
      {
        key: 'DELIVERIES_FAILED',
        permission: Permission.DELIVERIES_MANAGE,
        count: async () => ({
          count: await prisma.deliveryIncident.count({ where: { status: 'OPEN' } }),
        }),
      },
      {
        key: 'COURIER_APPLICATIONS',
        permission: Permission.COURIERS_MANAGE,
        count: async () => ({
          count: await prisma.courierProfile.count({ where: { status: 'APPLIED' } }),
        }),
      },
      {
        key: 'COMPENSATION',
        permission: Permission.COMPENSATION_MANAGE,
        count: async (userId) => ({
          count: await prisma.compensationProposal.count({
            where: { status: 'PROPOSED', proposedBy: { not: userId } },
          }),
        }),
      },
      {
        key: 'COURIER_ADDITIONS',
        permission: Permission.COURIER_PAY_MANAGE,
        count: async (userId) => {
          // The system proposes no addition, but the column allows it: such a row is nobody's own.
          const additions = await prisma.courierPayAddition.count({
            where: { status: 'PROPOSED', NOT: { proposedBy: userId } },
          });
          const reversals = await prisma.courierPayAdditionReversal.count({
            where: { status: 'PROPOSED', proposedBy: { not: userId } },
          });
          return { count: additions + reversals };
        },
      },
    );
  }
}
