import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver, type PolicyValue } from '../../configuration/configuration.public.js';
import { type ClaimOrderFacts, OrderClaimFacts } from '../../ordering/ordering.public.js';
import { CashRefundsService } from '../../payments/payments.public.js';
import { type ClaimRow, loadClaim } from './claim-views.js';

export const claimNotFound = () =>
  new DomainError('NOT_FOUND', 'CLAIM_NOT_FOUND', 'This claim does not exist.');
export const claimConflict = (code: string, message: string) =>
  new DomainError('CONFLICT', code, message);
export const claimStateConflict = () =>
  claimConflict('CLAIM_STATE_CONFLICT', 'The claim no longer allows this. Reload and try again.');

export type ClaimPolicy = PolicyValue<'orders.item_claims'>;

export const CLAIM_EVENTS = {
  opened: 'claim.opened',
  decided: 'claim.decided',
  replacementOffered: 'claim.replacement_offered',
  replacementAnswered: 'claim.replacement_answered',
} as const;

/** What every claim use case needs: the order's facts, the lock and the record. */
@Injectable()
export class ClaimRecords {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderClaimFacts,
    private readonly cashRefunds: CashRefundsService,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
  ) {}

  async now(db: TransactionClient = this.prisma): Promise<Date> {
    const [row] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return row!.now;
  }

  policy(marketId: string, db: TransactionClient = this.prisma): Promise<ClaimPolicy | null> {
    return this.policies.get('orders.item_claims', { marketId }, db);
  }

  async order(orderId: string, db: TransactionClient = this.prisma): Promise<ClaimOrderFacts> {
    const facts = await this.orders.of(orderId, db);
    if (!facts) throw new Error(`order ${orderId} of a claim not found`);
    return facts;
  }

  /**
   * The claim under the lock of its order (global lock order: order → payment → …), so claims,
   * answers, decisions and refunds of one order never overlap.
   */
  async lock(tx: TransactionClient, claimId: string): Promise<ClaimRow> {
    const first = await tx.itemClaim.findUnique({
      where: { id: claimId },
      select: { orderId: true },
    });
    if (!first) throw claimNotFound();
    await this.cashRefunds.lockCashChain(tx, first.orderId);
    return (await loadClaim(tx, claimId))!;
  }

  async reload(tx: TransactionClient, claimId: string): Promise<ClaimRow> {
    return (await loadClaim(tx, claimId))!;
  }

  async move(tx: TransactionClient, claim: ClaimRow, status: string): Promise<void> {
    await tx.itemClaim.update({
      where: { id: claim.id },
      data: { status, version: { increment: 1 }, updatedAt: new Date() },
    });
  }

  async announce(
    tx: TransactionClient,
    eventType: (typeof CLAIM_EVENTS)[keyof typeof CLAIM_EVENTS],
    claim: { id: string; orderId: string; storeId: string; customerId: string },
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.outbox.append(tx, {
      eventType,
      aggregateType: 'item_claim',
      aggregateId: claim.id,
      payload: {
        claimId: claim.id,
        orderId: claim.orderId,
        storeId: claim.storeId,
        customerId: claim.customerId,
        ...extra,
      },
    });
  }
}
