import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import {
  AccountQueries,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';

export interface CashBlockStatus {
  blocked: boolean;
  /** Customer-caused failed deliveries that count now. */
  noShows: number;
  threshold: number;
  windowDays: number;
  lastLift: { liftedBy: string; reason: string; createdAt: Date } | null;
}

const cashLock = (customerId: string) => `cash-orders:${customerId}`;

/**
 * D-021 no-show review: enough customer-caused failed deliveries block NEW cash orders until
 * staff lift the block. The block is computed, never stored; a lift clears the failures resolved
 * before it.
 */
@Injectable()
export class CashBlockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly deliveries: DeliveryService,
    private readonly accounts: AccountQueries,
    private readonly audit: AuditLogService,
  ) {}

  async status(customerId: string, db: TransactionClient = this.prisma): Promise<CashBlockStatus> {
    const policy = await this.policies.require('customer.no_show_review', {}, db);
    const [lastLift, clock, failed] = await Promise.all([
      db.cashBlockLift.findFirst({ where: { customerId }, orderBy: { createdAt: 'desc' } }),
      db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`,
      db.order.findMany({
        where: { customerId, status: 'FULFILLMENT_FAILED' },
        select: { id: true },
      }),
    ]);
    const noShows = failed.length
      ? await this.deliveries.customerFaultIncidents(
          db,
          failed.map((o) => o.id),
          {
            since: new Date(clock[0]!.now.getTime() - policy.windowDays * 86_400_000),
            resolvedAfter: lastLift?.createdAt ?? null,
          },
        )
      : 0;
    return {
      blocked: noShows >= policy.noShows,
      noShows,
      threshold: policy.noShows,
      windowDays: policy.windowDays,
      lastLift: lastLift
        ? { liftedBy: lastLift.liftedBy, reason: lastLift.reason, createdAt: lastLift.createdAt }
        : null,
    };
  }

  /** Staff view: only for existing accounts. */
  async view(customerId: string): Promise<CashBlockStatus> {
    await this.assertAccount(customerId);
    return this.status(customerId);
  }

  async lift(
    actor: { principal: Principal; ctx: RequestContext },
    customerId: string,
    reason: string,
  ): Promise<CashBlockStatus> {
    await this.assertAccount(customerId);
    if (actor.principal.userId === customerId) {
      throw new DomainError('FORBIDDEN', 'FORBIDDEN', 'You cannot review your own account.');
    }
    return this.prisma.$transaction(async (tx) => {
      // The same lock as order placement: two lifts, or a lift and an order, run one by one.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${cashLock(customerId)}))`;
      const before = await this.status(customerId, tx);
      if (!before.blocked) {
        throw new DomainError('CONFLICT', 'CASH_NOT_BLOCKED', 'This customer is not blocked.');
      }
      await tx.cashBlockLift.create({
        data: { customerId, liftedBy: actor.principal.userId, reason: reason.trim() },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'customer.cash_block_lifted',
          resourceType: 'user',
          resourceId: customerId,
          requestId: actor.ctx.requestId ?? null,
          metadata: { reason: reason.trim(), noShows: before.noShows },
        },
        tx,
      );
      return this.status(customerId, tx);
    });
  }

  private async assertAccount(customerId: string): Promise<void> {
    if (!(await this.accounts.contact(customerId))) {
      throw new DomainError('NOT_FOUND', 'USER_NOT_FOUND', 'This account does not exist.');
    }
  }
}
