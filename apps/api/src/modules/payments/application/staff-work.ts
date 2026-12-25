import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { StaffWorkRegistry } from '../../../platform/staff-work/staff-work.registry.js';
import { Permission } from '../../identity/identity.public.js';

/** Refunds, payment cases and cash differences waiting for Finance (T-WEB-018). */
@Injectable()
export class PaymentsStaffWork implements OnModuleInit {
  constructor(
    private readonly registry: StaffWorkRegistry,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const { prisma } = this;
    this.registry.register(
      {
        key: 'REFUND_REQUESTS',
        permission: Permission.REFUNDS_APPROVE,
        count: async (userId) => ({
          count: await prisma.refundRequest.count({
            where: { status: 'PROPOSED', proposedBy: { not: userId } },
          }),
        }),
      },
      {
        // To pay out, or paid by somebody else and waiting for a second person.
        key: 'CASH_REFUNDS',
        permission: Permission.REFUNDS_DISBURSE,
        count: async (userId) => ({
          count: await prisma.refund.count({
            where: {
              method: 'CASH',
              status: 'REQUESTED',
              NOT: { disbursement: { is: { status: 'RECORDED', recordedBy: userId } } },
            },
          }),
        }),
      },
      {
        key: 'PAYMENT_CASES',
        permission: Permission.PAYMENTS_RECONCILE,
        count: async (userId) => ({
          count: await prisma.paymentReconciliationCase.count({
            where: {
              status: { not: 'RESOLVED' },
              NOT: { status: 'RESOLUTION_PROPOSED', proposedBy: userId },
            },
          }),
          urgent: await prisma.paymentReconciliationCase.count({ where: { status: 'ESCALATED' } }),
        }),
      },
      {
        key: 'CASH_DIFFERENCES',
        permission: Permission.COURIER_CASH_RECORD,
        count: async (userId) => ({
          count: await prisma.cashDiscrepancy.count({
            where: {
              status: { not: 'RESOLVED' },
              NOT: { status: 'PROPOSED', proposedBy: userId },
            },
          }),
        }),
      },
    );
  }
}
