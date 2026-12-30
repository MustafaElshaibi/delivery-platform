import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { StaffWorkRegistry } from '../../../platform/staff-work/staff-work.registry.js';
import { Permission } from '../../identity/identity.public.js';

/** Statements, payouts and collections waiting for Finance (T-WEB-018). */
@Injectable()
export class SettlementStaffWork implements OnModuleInit {
  constructor(
    private readonly registry: StaffWorkRegistry,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const { prisma } = this;
    this.registry.register(
      {
        key: 'STATEMENTS',
        permission: Permission.SETTLEMENTS_APPROVE,
        count: async (userId) => ({
          count: await prisma.settlementStatement.count({
            where: { status: 'PENDING_APPROVAL', NOT: { submittedBy: userId } },
          }),
        }),
      },
      {
        key: 'PAYOUTS_TO_APPROVE',
        permission: Permission.PAYOUTS_APPROVE,
        count: async (userId) => ({
          count: await prisma.settlementPayout.count({
            where: {
              status: 'PREPARED',
              preparedBy: { not: userId },
              // Expired ones are closed by a job; until then nobody can approve them.
              expiresAt: { gt: new Date() },
            },
          }),
        }),
      },
      {
        key: 'PAYOUTS_TO_SEND',
        permission: Permission.PAYOUTS_EXECUTE,
        count: async () => ({
          count: await prisma.settlementPayout.count({ where: { status: 'APPROVED' } }),
        }),
      },
      {
        key: 'PAYOUT_CASES',
        permission: Permission.PAYOUTS_RECONCILE,
        count: async () => ({
          count: await prisma.settlementPayoutCase.count({ where: { status: 'OPEN' } }),
          urgent: await prisma.settlementPayoutCase.count({
            where: { status: 'OPEN', escalatedAt: { not: null } },
          }),
        }),
      },
      {
        key: 'PAYOUT_DESTINATIONS',
        permission: Permission.PAYOUT_DESTINATIONS_MANAGE,
        count: async (userId) => ({
          count: await prisma.payoutDestination.count({
            where: {
              status: { in: ['PENDING_VERIFICATION', 'REVERIFICATION_REQUIRED'] },
              proposedBy: { not: userId },
            },
          }),
        }),
      },
      {
        key: 'COLLECTIONS',
        permission: Permission.PAYOUTS_EXECUTE,
        count: async (userId) => ({
          count: await prisma.settlementCollection.count({
            where: { status: 'RECORDED', recordedBy: { not: userId } },
          }),
        }),
      },
    );
  }
}
