import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { payableFrom } from '../domain/schedule.js';
import type { Stream } from '../domain/statement.js';
import { SCHEDULE_POLICIES } from './run-scheduling.service.js';

/** When a statement with this period end may be paid; null = no waiting. */
export type PayableFrom = (periodEnd: Date) => Date | null;

export const waitingRefusal = (from: Date) =>
  new DomainError(
    'RULE_VIOLATION',
    'PAYOUT_WAITING_PERIOD',
    `This cannot be paid before ${from.toISOString()}.`,
    [{ field: 'payableFrom', issue: from.toISOString() }],
  );

/**
 * The waiting time of the market's schedule in force now (D-074l). The current value applies to
 * every unpaid statement, so a raised one also holds proposals prepared earlier.
 */
@Injectable()
export class PayoutWaiting {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
  ) {}

  async rule(
    stream: Stream,
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<PayableFrom> {
    const schedule = await this.policies.get(SCHEDULE_POLICIES[stream], { marketId }, db);
    return (periodEnd) =>
      schedule ? payableFrom(periodEnd, schedule.payoutWaitDays, schedule.timeZone) : null;
  }

  /** The database's clock: one instant for the whole transaction. */
  async now(db: TransactionClient): Promise<Date> {
    const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return clock!.now;
  }

  /** The latest date the statements still wait for, or null when all may be paid now. */
  async waitingUntil(
    db: TransactionClient,
    stream: Stream,
    marketId: string,
    statementIds: readonly string[],
  ): Promise<Date | null> {
    const from = await this.rule(stream, marketId, db);
    const statements = await db.settlementStatement.findMany({
      where: { id: { in: [...statementIds] } },
      select: { periodEnd: true },
    });
    const now = await this.now(db);
    const waiting = statements
      .map((s) => from(s.periodEnd))
      .filter((d): d is Date => d !== null && d > now)
      .sort((a, b) => b.getTime() - a.getTime());
    return waiting[0] ?? null;
  }
}
