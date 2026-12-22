import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { TicketRecords } from './ticket-records.js';

/**
 * Closes resolved tickets once their reopen window has passed (policy `support.tickets`, per
 * market). Safe in two workers at once and against a requester replying: each batch locks its
 * rows, skipping locked ones, and closes only what is still RESOLVED.
 */
@Injectable()
export class TicketClosing {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly records: TicketRecords,
  ) {}

  /** Returns how many tickets were closed. */
  async closeExpired(batchSize = 100, now = new Date()): Promise<number> {
    const markets = await this.prisma.$queryRaw<{ marketId: string | null }[]>`
      SELECT DISTINCT market_id::text AS "marketId" FROM support_tickets WHERE status = 'RESOLVED'`;
    let closed = 0;
    for (const { marketId } of markets) {
      const { reopenWindowDays } = await this.policies.require(
        'support.tickets',
        marketId ? { marketId } : {},
      );
      const cutoff = new Date(now.getTime() - reopenWindowDays * 86_400_000);
      for (;;) {
        const count = await this.closeBatch(marketId, cutoff, batchSize, now);
        closed += count;
        if (count < batchSize) break;
      }
    }
    return closed;
  }

  private closeBatch(
    marketId: string | null,
    cutoff: Date,
    batchSize: number,
    now: Date,
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM support_tickets
         WHERE status = 'RESOLVED'
           AND market_id IS NOT DISTINCT FROM ${marketId}::uuid
           AND resolved_at <= ${cutoff.toISOString()}::timestamptz
         ORDER BY resolved_at
         LIMIT ${batchSize}
           FOR UPDATE SKIP LOCKED`;
      for (const { id } of due) {
        const ticket = await tx.supportTicket.update({
          where: { id },
          data: { status: 'CLOSED', closedAt: now, version: { increment: 1 } },
        });
        await this.records.changed(
          tx,
          ticket,
          { type: 'SYSTEM', userId: null, requestId: null },
          { kind: 'STATUS', from: 'RESOLVED', to: 'CLOSED' },
        );
      }
      return due.length;
    });
  }
}
