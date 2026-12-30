import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import {
  CAPPED_PAGE_SIZE,
  Paged,
  pageOfRows,
  unknownCursor,
} from '../../../platform/http/paging.js';
import { FileQueries } from '../../files/files.public.js';
import {
  type MemberPrincipal,
  MembershipAccess,
  MerchantQueries,
} from '../../merchants/merchants.public.js';
import { type ClaimOrderFacts, OrderClaimFacts } from '../../ordering/ordering.public.js';
import { CashRefundsService, type ClaimPaymentFacts } from '../../payments/payments.public.js';
import {
  claimLineAmounts,
  type ClaimKind,
  type ClaimResponse,
  isWholeOrder,
} from '../domain/claims.js';
import {
  CLAIM_EVENTS,
  claimConflict,
  claimNotFound,
  claimStateConflict,
  type ClaimPolicy,
  ClaimRecords,
} from './claim-records.js';
import {
  CLAIM_INCLUDE,
  type ClaimRow,
  courierView,
  type CourierClaimView,
  type CustomerClaimView,
  customerView,
  loadClaim,
  type StoreClaimView,
  storeView,
} from './claim-views.js';

export interface NewClaim {
  kind: ClaimKind;
  note?: string | null;
  photoFileId: string;
  items: { orderItemId: string; quantity: number }[];
}

export type ClaimUnavailableReason =
  'NOT_OFFERED' | 'NOT_DELIVERED' | 'NOT_CASH' | 'CASH_NOT_RECORDED' | 'TOO_LATE' | 'NOTHING_LEFT';

export interface OrderClaimsView {
  /** Whether a new claim can be made now; `reason` says why not. */
  canClaim: boolean;
  reason: ClaimUnavailableReason | null;
  deadline: Date | null;
  currency: string;
  items: {
    orderItemId: string;
    name: string;
    nameAr: string | null;
    variantName: string | null;
    quantity: number;
    claimableQuantity: number;
  }[];
  claims: CustomerClaimView[];
}

const orderNotFound = () => new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'Order not found.');

const REFUSAL_TEXT: Record<ClaimUnavailableReason, string> = {
  NOT_OFFERED: 'Claims are not offered here.',
  NOT_DELIVERED: 'Only a delivered order can be claimed about.',
  NOT_CASH: 'Only cash orders can be claimed about here.',
  CASH_NOT_RECORDED: 'The cash of this order was not recorded as collected.',
  TOO_LATE: 'The time to report a problem with this order is over.',
  NOTHING_LEFT: 'Every item of this order was already reported.',
};

@Injectable()
export class ClaimsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly records: ClaimRecords,
    private readonly idempotency: IdempotencyService,
    private readonly orders: OrderClaimFacts,
    private readonly cashRefunds: CashRefundsService,
    private readonly membership: MembershipAccess,
    private readonly stores: MerchantQueries,
    private readonly files: FileQueries,
  ) {}

  // ── customer ──────────────────────────────────────────────────────────────

  async forOrder(userId: string, orderId: string): Promise<OrderClaimsView> {
    const order = await this.ownOrder(this.prisma, userId, orderId);
    const claims = await this.prisma.itemClaim.findMany({
      where: { orderId },
      include: CLAIM_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const states = await this.cashRefunds.claimRefundStates(
      claims.flatMap((c) => (c.refundId ? [c.refundId] : [])),
    );
    const eligibility = await this.eligibility(this.prisma, order, claims);
    return {
      canClaim: eligibility.reason === null,
      reason: eligibility.reason,
      deadline: eligibility.deadline,
      currency: order.currency,
      items: order.lines
        .filter((l) => l.quantity > 0)
        .map((l) => ({
          orderItemId: l.orderItemId,
          name: l.name,
          nameAr: l.nameAr,
          variantName: l.variantName,
          quantity: l.quantity,
          claimableQuantity: Math.max(
            0,
            l.quantity - (eligibility.claimed.get(l.orderItemId) ?? 0),
          ),
        })),
      claims: claims.map((c) =>
        customerView(c, order, c.refundId ? (states.get(c.refundId) ?? null) : null),
      ),
    };
  }

  async open(userId: string, orderId: string, input: NewClaim, key: string) {
    await this.ownOrder(this.prisma, userId, orderId);
    return this.idempotency.execute<CustomerClaimView>(
      {
        scope: `user:${userId}`,
        operation: 'claim.open',
        key,
        requestHash: hashRequest({ orderId, ...input }),
      },
      async (tx) => ({ status: 201, body: await this.openInTx(tx, userId, orderId, input) }),
    );
  }

  private async openInTx(
    tx: TransactionClient,
    userId: string,
    orderId: string,
    input: NewClaim,
  ): Promise<CustomerClaimView> {
    // Order, then payment: a second claim or a refund of this order waits here.
    const payment = await this.cashRefunds.claimPayment(orderId, tx);
    if (!payment) throw this.refused('NOT_CASH');
    await this.cashRefunds.lockCashChain(tx, orderId);
    const order = await this.ownOrder(tx, userId, orderId);
    const earlier = await tx.itemClaim.findMany({ where: { orderId }, include: CLAIM_INCLUDE });
    const state = await this.eligibility(tx, order, earlier);
    if (state.reason) throw this.refused(state.reason);

    const requested = new Map(input.items.map((i) => [i.orderItemId, i.quantity]));
    if (requested.size !== input.items.length) {
      throw new DomainError('INVALID_INPUT', 'CLAIM_ITEMS_INVALID', 'Name each item once.');
    }
    for (const [orderItemId, quantity] of requested) {
      const line = order.lines.find((l) => l.orderItemId === orderItemId && l.quantity > 0);
      if (!line) {
        throw new DomainError(
          'INVALID_INPUT',
          'CLAIM_ITEMS_INVALID',
          'An item is not part of this order.',
        );
      }
      if (quantity > line.quantity - (state.claimed.get(orderItemId) ?? 0)) {
        throw claimConflict(
          'ITEM_ALREADY_CLAIMED',
          'That quantity was already reported for this item.',
        );
      }
    }
    if (
      !(await this.files.isAttachable('ITEM_CLAIM_PHOTO', input.photoFileId, userId)) ||
      (await tx.itemClaim.findUnique({ where: { photoFileId: input.photoFileId } }))
    ) {
      throw new DomainError(
        'RULE_VIOLATION',
        'EVIDENCE_NOT_ATTACHABLE',
        'Upload the photo again and attach that upload.',
      );
    }

    const amounts = claimLineAmounts({
      lines: order.lines,
      commissionMinor: order.commissionMinor,
      merchantFundedDiscount: order.merchantDiscountMinor > 0n,
      claimedBefore: state.claimed,
      requested,
    });
    const wholeOrder = isWholeOrder(order.lines, state.claimed, requested);
    const policy = state.policy!;
    const now = await this.records.now(tx);
    const note = input.note?.trim() || null;
    const claim = await tx.itemClaim.create({
      data: {
        orderId,
        customerId: userId,
        merchantId: order.merchantId,
        storeId: order.storeId,
        marketId: order.marketId,
        currency: order.currency,
        courierId: state.payment!.courierId,
        ownCourier: state.payment!.ownCourier,
        kind: input.kind,
        note,
        photoFileId: input.photoFileId,
        wholeOrder,
        deliveryFeeMinor: wholeOrder ? order.deliveryFeeMinor : 0n,
        answersDueAt: new Date(now.getTime() + policy.answerWindowHours * 3_600_000),
        claimDeadline: state.deadline!,
        createdAt: now,
        updatedAt: now,
      },
    });
    await tx.itemClaimLine.createMany({
      data: amounts.map((a) => ({ claimId: claim.id, ...a })),
    });
    await this.records.announce(tx, CLAIM_EVENTS.opened, claim, { courierId: claim.courierId });
    return customerView((await loadClaim(tx, claim.id))!, order, null);
  }

  private refused(reason: ClaimUnavailableReason): DomainError {
    return new DomainError('CONFLICT', `CLAIM_${reason}`, REFUSAL_TEXT[reason]);
  }

  private async ownOrder(
    db: TransactionClient,
    userId: string,
    orderId: string,
  ): Promise<ClaimOrderFacts> {
    const order = await this.orders.of(orderId, db);
    if (!order || order.customerId !== userId) throw orderNotFound();
    return order;
  }

  private async eligibility(
    db: TransactionClient,
    order: ClaimOrderFacts,
    claims: ClaimRow[],
  ): Promise<{
    reason: ClaimUnavailableReason | null;
    deadline: Date | null;
    claimed: Map<string, number>;
    policy: ClaimPolicy | null;
    payment: ClaimPaymentFacts | null;
  }> {
    const claimed = new Map<string, number>();
    for (const line of claims.flatMap((c) => c.lines)) {
      claimed.set(line.orderItemId, (claimed.get(line.orderItemId) ?? 0) + line.quantity);
    }
    const policy = await this.records.policy(order.marketId, db);
    const payment = await this.cashRefunds.claimPayment(order.orderId, db);
    let deadline: Date | null = null;
    if (policy?.enabled && order.status === 'COMPLETED' && order.closedAt) {
      const hours = (await this.stores.sellsFood(order.storeId, db))
        ? policy.foodWindowHours
        : policy.otherWindowHours;
      deadline = new Date(order.closedAt.getTime() + hours * 3_600_000);
    }
    const left = order.lines.some((l) => l.quantity > (claimed.get(l.orderItemId) ?? 0));
    const reason: ClaimUnavailableReason | null = !policy?.enabled
      ? 'NOT_OFFERED'
      : order.paymentMethod !== 'CASH'
        ? 'NOT_CASH'
        : order.status !== 'COMPLETED' || !deadline
          ? 'NOT_DELIVERED'
          : payment?.status !== 'COLLECTED'
            ? 'CASH_NOT_RECORDED'
            : (await this.records.now(db)) > deadline
              ? 'TOO_LATE'
              : !left
                ? 'NOTHING_LEFT'
                : null;
    return { reason, deadline, claimed, policy, payment };
  }

  /** The customer says yes or no to getting the item instead of money (D-074j). */
  async respondToReplacement(userId: string, orderId: string, claimId: string, accept: boolean) {
    return this.customerAct(userId, orderId, claimId, async (tx, claim) => {
      if (claim.status !== 'REPLACEMENT_OFFERED') throw claimStateConflict();
      await tx.itemClaimReplacement.update({
        where: { claimId },
        data: { accepted: accept, respondedAt: await this.records.now(tx) },
      });
      await this.records.move(tx, claim, accept ? 'REPLACEMENT_ACCEPTED' : 'OPEN');
      await this.records.announce(tx, CLAIM_EVENTS.replacementAnswered, claim, { accept });
    });
  }

  /** The customer says whether the replacement arrived: it replaces the refund, or does not. */
  async confirmReplacement(userId: string, orderId: string, claimId: string, received: boolean) {
    return this.customerAct(userId, orderId, claimId, async (tx, claim) => {
      if (claim.status !== 'REPLACEMENT_ACCEPTED') throw claimStateConflict();
      await tx.itemClaimReplacement.update({
        where: { claimId },
        data: {
          outcome: received ? 'DELIVERED' : 'NOT_DELIVERED',
          outcomeSource: 'CUSTOMER',
          outcomeBy: userId,
          outcomeAt: await this.records.now(tx),
        },
      });
      await this.records.move(tx, claim, received ? 'REPLACED' : 'OPEN');
    });
  }

  private async customerAct(
    userId: string,
    orderId: string,
    claimId: string,
    work: (tx: TransactionClient, claim: ClaimRow) => Promise<void>,
  ): Promise<CustomerClaimView> {
    const order = await this.ownOrder(this.prisma, userId, orderId);
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.itemClaim.findFirst({ where: { id: claimId, orderId } });
      if (!found) throw claimNotFound();
      await work(tx, await this.records.lock(tx, claimId));
      return customerView(await this.records.reload(tx, claimId), order, null);
    });
  }

  // ── store ─────────────────────────────────────────────────────────────────

  async storeClaims(
    who: MemberPrincipal,
    storeId: string,
    page: { cursor?: string; limit?: number },
  ): Promise<Paged<StoreClaimView>> {
    await this.membership.forStore(who, storeId, 'orders.handle', { write: false });
    const rows = await this.page({ storeId }, page);
    const orders = await this.orders.many(rows.map((r) => r.orderId));
    return pageOfRows(rows, page.limit ?? CAPPED_PAGE_SIZE, (c) =>
      storeView(c, orders.get(c.orderId)!),
    );
  }

  async storePhoto(who: MemberPrincipal, storeId: string, claimId: string) {
    await this.membership.forStore(who, storeId, 'orders.handle', { write: false });
    const claim = await this.prisma.itemClaim.findFirst({ where: { id: claimId, storeId } });
    if (!claim) throw claimNotFound();
    return this.files.privateDownload('ITEM_CLAIM_PHOTO', claim.photoFileId);
  }

  async storeAnswer(
    who: MemberPrincipal,
    storeId: string,
    claimId: string,
    input: { response: ClaimResponse; note?: string | null },
  ): Promise<StoreClaimView> {
    return this.storeAct(who, storeId, claimId, async (tx, claim) => {
      await this.answer(tx, claim, 'STORE', who.userId, input);
    });
  }

  /** The store offers to send the item instead of money (D-074j). Once per claim. */
  async offerReplacement(
    who: MemberPrincipal,
    storeId: string,
    claimId: string,
    note: string | null,
  ): Promise<StoreClaimView> {
    return this.storeAct(who, storeId, claimId, async (tx, claim) => {
      if (claim.status !== 'OPEN') throw claimStateConflict();
      if (claim.replacement) {
        throw claimConflict('REPLACEMENT_ALREADY_OFFERED', 'A replacement was already offered.');
      }
      await tx.itemClaimReplacement.create({
        data: { claimId, note: note?.trim() || null, offeredBy: who.userId },
      });
      await this.records.move(tx, claim, 'REPLACEMENT_OFFERED');
      await this.records.announce(tx, CLAIM_EVENTS.replacementOffered, claim);
    });
  }

  async withdrawReplacement(
    who: MemberPrincipal,
    storeId: string,
    claimId: string,
  ): Promise<StoreClaimView> {
    return this.storeAct(who, storeId, claimId, async (tx, claim) => {
      if (claim.status !== 'REPLACEMENT_OFFERED' && claim.status !== 'REPLACEMENT_ACCEPTED') {
        throw claimStateConflict();
      }
      await tx.itemClaimReplacement.update({
        where: { claimId },
        data: {
          outcome: 'WITHDRAWN',
          outcomeSource: 'STORE',
          outcomeBy: who.userId,
          outcomeAt: await this.records.now(tx),
        },
      });
      await this.records.move(tx, claim, 'OPEN');
    });
  }

  private async storeAct(
    who: MemberPrincipal,
    storeId: string,
    claimId: string,
    work: (tx: TransactionClient, claim: ClaimRow) => Promise<void>,
  ): Promise<StoreClaimView> {
    return this.prisma.$transaction(async (tx) => {
      await this.membership.forStore(who, storeId, 'orders.handle', { write: true }, tx);
      const found = await tx.itemClaim.findFirst({ where: { id: claimId, storeId } });
      if (!found) throw claimNotFound();
      await work(tx, await this.records.lock(tx, claimId));
      const claim = await this.records.reload(tx, claimId);
      return storeView(claim, await this.records.order(claim.orderId, tx));
    });
  }

  // ── courier ───────────────────────────────────────────────────────────────

  async courierClaims(
    courierId: string,
    page: { cursor?: string; limit?: number },
  ): Promise<Paged<CourierClaimView>> {
    const rows = await this.page({ courierId }, page);
    const orders = await this.orders.many(rows.map((r) => r.orderId));
    return pageOfRows(rows, page.limit ?? CAPPED_PAGE_SIZE, (c) =>
      courierView(c, orders.get(c.orderId)!),
    );
  }

  async courierAnswer(
    courierId: string,
    claimId: string,
    input: { response: ClaimResponse; note?: string | null },
  ): Promise<CourierClaimView> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.itemClaim.findFirst({ where: { id: claimId, courierId } });
      if (!found) throw claimNotFound();
      await this.answer(tx, await this.records.lock(tx, claimId), 'COURIER', courierId, input);
      const claim = await this.records.reload(tx, claimId);
      return courierView(claim, await this.records.order(claim.orderId, tx));
    });
  }

  // ── shared ────────────────────────────────────────────────────────────────

  /** One answer each, while the claim is undecided; a late one is still shown to staff. */
  private async answer(
    tx: TransactionClient,
    claim: ClaimRow,
    party: 'STORE' | 'COURIER',
    userId: string,
    input: { response: ClaimResponse; note?: string | null },
  ): Promise<void> {
    if (claim.status === 'DECIDED' || claim.status === 'REPLACED') throw claimStateConflict();
    if (claim.answers.some((a) => a.party === party)) {
      throw claimConflict('CLAIM_ALREADY_ANSWERED', 'This claim was already answered.');
    }
    await tx.itemClaimAnswer.create({
      data: {
        claimId: claim.id,
        party,
        response: input.response,
        note: input.note?.trim() || null,
        answeredBy: userId,
      },
    });
  }

  private async page(
    where: { storeId: string } | { courierId: string },
    page: { cursor?: string; limit?: number },
  ): Promise<ClaimRow[]> {
    const after = page.cursor
      ? await this.prisma.itemClaim.findFirst({
          where: { id: page.cursor, ...where },
          select: { id: true, createdAt: true },
        })
      : null;
    if (page.cursor && !after) throw unknownCursor();
    return this.prisma.itemClaim.findMany({
      where: {
        ...where,
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      include: CLAIM_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: (page.limit ?? CAPPED_PAGE_SIZE) + 1,
    });
  }
}
