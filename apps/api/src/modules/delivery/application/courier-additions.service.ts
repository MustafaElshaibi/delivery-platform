import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { MarketQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  ADDITION_MAX_MINOR,
  type AdditionRuleKind,
  additionsForResolution,
  type ManualAdditionKind,
  waitingAddition,
  wholeMinutes,
} from '../domain/courier-additions.js';
import type { PayoutContext } from '../domain/payout-rules.js';
import { AccrualPostingService } from './accrual-posting.service.js';
import { AdditionRates, type AdditionRuleRow, TERM_COLUMN } from './addition-rates.js';
import { OrderParties } from '../../ordering/ordering.public.js';

export type AdditionKindValue = AdditionRuleKind | ManualAdditionKind;
export type AdditionStatusValue = 'PROPOSED' | 'APPROVED' | 'REJECTED';

export interface AdditionReversalView {
  id: string;
  status: AdditionStatusValue;
  reason: string;
  proposedBy: string;
  createdAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
}

export interface CourierAdditionView {
  id: string;
  deliveryId: string;
  orderId: string;
  orderNumber: string;
  courierId: string;
  marketId: string;
  currency: string;
  currencyExponent: number;
  kind: AdditionKindValue;
  amountMinor: string;
  ruleId: string | null;
  ruleVersion: number | null;
  details: Record<string, unknown> | null;
  reason: string | null;
  status: AdditionStatusValue;
  proposedBy: string | null;
  createdAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  /** Its reversal, proposed or approved (a rejected proposal only until another is made). */
  reversal: AdditionReversalView | null;
  /** Approved and not yet in the ledger: the only additions that can be reversed. */
  reversible: boolean;
}

type Actor = { principal: Principal; ctx: RequestContext };

export const merchantCourierNotPaid = () =>
  new DomainError(
    'RULE_VIOLATION',
    'MERCHANT_COURIER_NOT_PAID_BY_PLATFORM',
    "The delivery was made by the merchant's own courier, who is paid by the merchant.",
  );
type Row = Awaited<ReturnType<PrismaService['courierPayAddition']['findFirstOrThrow']>> & {
  delivery: { orderId: string };
};
const WITH_DELIVERY = { delivery: { select: { orderId: true } } } as const;
type ReversalRow = Awaited<
  ReturnType<PrismaService['courierPayAdditionReversal']['findFirstOrThrow']>
>;
const additionNotFound = () =>
  new DomainError('NOT_FOUND', 'ADDITION_NOT_FOUND', 'This courier pay addition does not exist.');
const alreadyPosted = () =>
  new DomainError(
    'CONFLICT',
    'ADDITION_ALREADY_POSTED',
    'This addition is already in the books, so it cannot be reversed here.',
  );

interface DeliveryFacts {
  id: string;
  marketId: string;
  storeId: string;
  serviceAreaId: string | null;
  currency: string;
  courierId: string | null;
  assignmentId: string | null;
  /** STORE: the merchant's courier, who earns nothing from the platform (D-014). */
  leg: 'STORE' | 'PLATFORM';
}

/**
 * Courier pay additions (T-DELIVERY-012, D-011). Calculated additions are created in the same
 * transaction as the event that earns them (waiting time at pickup; failed delivery and return
 * trip when support resolves an incident that is not the courier's fault) from the Finance-entered
 * rate in force; with no rate nothing is added. Manual bonuses and adjustments are proposed by one
 * person and decided by another. An addition is posted to the ledger (N7, D-040) in the same
 * transaction that makes it approved: at creation for calculated rows, at approval for manual
 * ones; a rejection posts nothing. The courier sees approved additions in the earnings view.
 */
@Injectable()
export class CourierAdditionsService {
  constructor(
    private readonly orderRefs: OrderParties,
    private readonly prisma: PrismaService,
    private readonly rates: AdditionRates,
    private readonly merchants: MerchantQueries,
    private readonly markets: MarketQueries,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
    private readonly accruals: AccrualPostingService,
  ) {}

  /**
   * Waiting pay at the branch, called when the courier picks up: whole minutes since this courier
   * arrived, beyond the grace period. A repeated call changes nothing (one row per delivery).
   */
  async recordWaiting(tx: TransactionClient, deliveryId: string, courierId: string): Promise<void> {
    const arrival = await tx.deliveryStatusHistory.findFirst({
      where: { deliveryId, toStatus: 'AT_STORE', actorId: courierId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (!arrival) return;
    const facts = await this.facts(tx, deliveryId);
    if (!facts.assignmentId || facts.leg === 'STORE') return;
    const rule = await this.ruleFor(tx, facts, 'WAITING_TIME');
    if (!rule) return;
    const clock = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const calc = waitingAddition(rule, wholeMinutes(arrival.createdAt, clock[0]!.now));
    if (calc.amountMinor <= 0n) return;
    await this.insertCalculated(tx, facts, courierId, 'WAITING_TIME', calc.amountMinor, rule, {
      waitedMinutes: calc.waitedMinutes,
      graceMinutes: calc.graceMinutes,
      paidMinutes: calc.paidMinutes,
      capped: calc.capped,
    });
  }

  /**
   * Pay for a failed delivery and its return trip, called when support resolves an incident: only
   * when the courier is not the responsible party, and only where a rate is in force.
   */
  async recordForResolution(
    tx: TransactionClient,
    deliveryId: string,
    input: Parameters<typeof additionsForResolution>[0],
  ): Promise<void> {
    const kinds = additionsForResolution(input);
    if (kinds.length === 0) return;
    const facts = await this.facts(tx, deliveryId);
    if (!facts.courierId || !facts.assignmentId || facts.leg === 'STORE') return;
    for (const kind of kinds) {
      const rule = await this.ruleFor(tx, facts, kind);
      if (!rule || rule.fixedMinor === null) continue;
      await this.insertCalculated(tx, facts, facts.courierId, kind, rule.fixedMinor, rule, {
        resolution: input.resolution,
        responsibleParty: input.responsibleParty,
      });
    }
  }

  /**
   * The rate that applies to the courier now holding the delivery: the one fixed with their
   * assignment (shown on the offer), even if it has since been replaced or retired. Assignments
   * from before the snapshot keep the earlier behaviour: the zone, city or market rate in force
   * now (never a courier rate, which did not exist and could be lower).
   */
  private async ruleFor(
    tx: TransactionClient,
    facts: DeliveryFacts,
    kind: AdditionRuleKind,
  ): Promise<AdditionRuleRow | null> {
    const snapshot = await tx.deliveryAssignment.findUniqueOrThrow({
      where: { id: facts.assignmentId! },
      select: {
        additionTermsAt: true,
        waitingRuleId: true,
        failedDeliveryRuleId: true,
        returnTripRuleId: true,
      },
    });
    if (!snapshot.additionTermsAt) {
      return this.rates.resolve(kind, await this.contextOf(tx, facts), tx);
    }
    const ruleId = snapshot[TERM_COLUMN[kind]];
    return ruleId ? tx.courierAdditionRule.findUniqueOrThrow({ where: { id: ruleId } }) : null;
  }

  async list(filter: {
    status?: AdditionStatusValue;
    courierId?: string;
    reversalStatus?: AdditionStatusValue;
  }): Promise<CourierAdditionView[]> {
    const rows = await this.prisma.courierPayAddition.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.courierId ? { courierId: filter.courierId } : {}),
        ...(filter.reversalStatus
          ? { reversals: { some: { status: filter.reversalStatus } } }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: WITH_DELIVERY,
    });
    return this.views(this.prisma, rows);
  }

  /**
   * The courier's approved additions since a time (newest 200, exact total), for earnings. A
   * reversed one stays listed, marked, and is left out of the total.
   */
  async approvedSince(courierId: string, since: Date) {
    const where = { courierId, status: 'APPROVED' as const, createdAt: { gte: since } };
    const owed = { ...where, reversals: { none: { status: 'APPROVED' as const } } };
    const [rows, sum] = await Promise.all([
      this.prisma.courierPayAddition.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 200,
        select: {
          id: true,
          deliveryId: true,
          kind: true,
          amountMinor: true,
          createdAt: true,
          reversals: { where: { status: 'APPROVED' }, select: { id: true } },
        },
      }),
      this.prisma.courierPayAddition.aggregate({ where: owed, _sum: { amountMinor: true } }),
    ]);
    return {
      totalMinor: (sum._sum.amountMinor ?? 0n).toString(),
      rows: rows.map((r) => ({
        id: r.id,
        deliveryId: r.deliveryId,
        kind: r.kind as AdditionKindValue,
        amountMinor: r.amountMinor.toString(),
        createdAt: r.createdAt,
        reversed: r.reversals.length > 0,
      })),
    };
  }

  async propose(
    deliveryId: string,
    input: { marketId: string; kind: ManualAdditionKind; amountMinor: string; reason: string },
    actor: Actor,
  ): Promise<CourierAdditionView> {
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'Explain the addition.');
    }
    const amountMinor = BigInt(input.amountMinor);
    if (amountMinor <= 0n || amountMinor > ADDITION_MAX_MINOR) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'The amount is not valid.');
    }
    return this.prisma.$transaction(async (tx) => {
      const exists = await tx.delivery.findUnique({
        where: { id: deliveryId },
        select: { id: true },
      });
      if (!exists) {
        throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
      }
      const facts = await this.facts(tx, deliveryId);
      if (facts.marketId !== input.marketId) {
        throw new DomainError(
          'RULE_VIOLATION',
          'DELIVERY_MARKET_MISMATCH',
          'This delivery belongs to another market, so its currency differs.',
          [{ field: 'marketId', issue: 'not the delivery market' }],
        );
      }
      if (!facts.courierId || !facts.assignmentId) {
        throw new DomainError('RULE_VIOLATION', 'NO_COURIER', 'This delivery has no courier.');
      }
      if (facts.leg === 'STORE') throw merchantCourierNotPaid();
      assertNotOwnPay(actor.principal.userId, facts.courierId);
      const row = await tx.courierPayAddition.create({
        data: {
          deliveryId,
          assignmentId: facts.assignmentId,
          courierId: facts.courierId,
          marketId: facts.marketId,
          currency: facts.currency,
          kind: input.kind,
          amountMinor,
          reason,
          status: 'PROPOSED',
          proposedBy: actor.principal.userId,
        },
        include: WITH_DELIVERY,
      });
      await this.record(tx, 'proposed', row, actor);
      return (await this.views(tx, [row]))[0]!;
    });
  }

  async decide(
    id: string,
    status: 'APPROVED' | 'REJECTED',
    note: string | undefined,
    actor: Actor,
  ): Promise<CourierAdditionView> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.courierPayAddition.findUnique({ where: { id } });
      if (!before || before.proposedBy === null) {
        throw new DomainError(
          'NOT_FOUND',
          'ADDITION_NOT_FOUND',
          'This courier pay addition proposal does not exist.',
        );
      }
      assertNotOwnPay(actor.principal.userId, before.courierId);
      if (before.proposedBy === actor.principal.userId) {
        throw new DomainError(
          'FORBIDDEN',
          'FOUR_EYES_REQUIRED',
          'A different person must decide your proposal.',
        );
      }
      const changed = await tx.courierPayAddition.updateMany({
        where: { id, status: 'PROPOSED' },
        data: {
          status,
          decidedBy: actor.principal.userId,
          decidedAt: new Date(),
          decisionNote: note?.trim() || null,
        },
      });
      if (changed.count !== 1) {
        throw new DomainError(
          'CONFLICT',
          'ADDITION_ALREADY_DECIDED',
          'This proposal is already decided.',
        );
      }
      const row = await tx.courierPayAddition.findUniqueOrThrow({
        where: { id },
        include: WITH_DELIVERY,
      });
      if (status === 'APPROVED') await this.accruals.postAddition(tx, row);
      await this.record(tx, status === 'APPROVED' ? 'approved' : 'rejected', row, actor);
      return (await this.views(tx, [row]))[0]!;
    });
  }

  /**
   * Proposes reversing the whole of an approved addition. Refused once it is posted to the ledger
   * (only additions from before postings, not yet back-posted, are not). Nothing is changed or
   * deducted until a second person approves, and the addition itself is never edited.
   */
  async proposeReversal(
    additionId: string,
    input: { reason: string },
    actor: Actor,
  ): Promise<CourierAdditionView> {
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'Explain the reversal.');
    }
    return this.prisma.$transaction(async (tx) => {
      const addition = await this.lockAddition(tx, additionId);
      assertNotOwnPay(actor.principal.userId, addition.courierId);
      if (addition.status !== 'APPROVED') {
        throw new DomainError(
          'CONFLICT',
          'ADDITION_NOT_APPROVED',
          'Only an approved addition can be reversed.',
        );
      }
      await this.assertNotPosted(tx, additionId);
      const live = await tx.courierPayAdditionReversal.count({
        where: { additionId, status: { not: 'REJECTED' } },
      });
      if (live > 0) {
        throw new DomainError(
          'CONFLICT',
          'ADDITION_REVERSAL_EXISTS',
          'This addition already has a reversal.',
        );
      }
      const reversal = await tx.courierPayAdditionReversal.create({
        data: {
          additionId,
          courierId: addition.courierId,
          marketId: addition.marketId,
          currency: addition.currency,
          amountMinor: addition.amountMinor,
          reason,
          proposedBy: actor.principal.userId,
        },
      });
      await this.recordReversal(tx, 'proposed', reversal, actor);
      return (await this.views(tx, [addition]))[0]!;
    });
  }

  async decideReversal(
    reversalId: string,
    status: 'APPROVED' | 'REJECTED',
    note: string | undefined,
    actor: Actor,
  ): Promise<CourierAdditionView> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.courierPayAdditionReversal.findUnique({ where: { id: reversalId } });
      if (!before) {
        throw new DomainError(
          'NOT_FOUND',
          'ADDITION_REVERSAL_NOT_FOUND',
          'This reversal proposal does not exist.',
        );
      }
      assertNotOwnPay(actor.principal.userId, before.courierId);
      if (before.proposedBy === actor.principal.userId) {
        throw new DomainError(
          'FORBIDDEN',
          'FOUR_EYES_REQUIRED',
          'A different person must decide your proposal.',
        );
      }
      const addition = await this.lockAddition(tx, before.additionId);
      // It may have been back-posted since the proposal.
      if (status === 'APPROVED') await this.assertNotPosted(tx, addition.id);
      const changed = await tx.courierPayAdditionReversal.updateMany({
        where: { id: reversalId, status: 'PROPOSED' },
        data: {
          status,
          decidedBy: actor.principal.userId,
          decidedAt: new Date(),
          decisionNote: note?.trim() || null,
        },
      });
      if (changed.count !== 1) {
        throw new DomainError(
          'CONFLICT',
          'ADDITION_REVERSAL_ALREADY_DECIDED',
          'This reversal proposal is already decided.',
        );
      }
      const reversal = await tx.courierPayAdditionReversal.findUniqueOrThrow({
        where: { id: reversalId },
      });
      await this.recordReversal(
        tx,
        status === 'APPROVED' ? 'approved' : 'rejected',
        reversal,
        actor,
      );
      return (await this.views(tx, [addition]))[0]!;
    });
  }

  /** Orders reversals of one addition among themselves and with the back-posting. */
  private async lockAddition(tx: TransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT id FROM courier_pay_additions WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.courierPayAddition.findUnique({ where: { id }, include: WITH_DELIVERY });
    if (!row) throw additionNotFound();
    return row;
  }

  private async assertNotPosted(tx: TransactionClient, additionId: string): Promise<void> {
    if ((await this.accruals.postedAdditions(tx, [additionId])).has(additionId)) {
      throw alreadyPosted();
    }
  }

  private async recordReversal(
    tx: TransactionClient,
    step: 'proposed' | 'approved' | 'rejected',
    row: ReversalRow,
    actor: Actor,
  ): Promise<void> {
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: `delivery.pay_addition_reversal_${step}`,
        resourceType: 'courier_pay_addition_reversal',
        resourceId: row.id,
        requestId: actor.ctx.requestId ?? null,
        metadata: {
          additionId: row.additionId,
          courierId: row.courierId,
          amountMinor: row.amountMinor.toString(),
          currency: row.currency,
          reason: row.reason,
          decisionNote: row.decisionNote,
        },
      },
      tx,
    );
    await this.outbox.append(tx, {
      eventType: `delivery.pay_addition_reversal_${step}`,
      aggregateType: 'courier_pay_addition_reversal',
      aggregateId: row.id,
      payload: { reversalId: row.id, additionId: row.additionId },
    });
  }

  private async facts(tx: TransactionClient, deliveryId: string): Promise<DeliveryFacts> {
    const d = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: {
        id: true,
        marketId: true,
        storeId: true,
        serviceAreaId: true,
        currency: true,
        courierId: true,
        assignmentId: true,
        leg: true,
      },
    });
    return d;
  }

  private async contextOf(tx: TransactionClient, facts: DeliveryFacts): Promise<PayoutContext> {
    const store = await this.merchants.storeContext(facts.storeId, tx);
    return {
      serviceAreaId: facts.serviceAreaId,
      cityId: store?.cityId ?? null,
      marketId: facts.marketId,
    };
  }

  private async insertCalculated(
    tx: TransactionClient,
    facts: DeliveryFacts,
    courierId: string,
    kind: AdditionRuleKind,
    amountMinor: bigint,
    rule: { id: string; version: number },
    details: Record<string, unknown>,
  ): Promise<void> {
    // One calculated row per delivery and kind (unique index): a repeat inserts nothing.
    const created = await tx.courierPayAddition.createMany({
      data: [
        {
          deliveryId: facts.id,
          assignmentId: facts.assignmentId!,
          courierId,
          marketId: facts.marketId,
          currency: facts.currency,
          kind,
          amountMinor,
          ruleId: rule.id,
          ruleVersion: rule.version,
          details: details as object,
          status: 'APPROVED',
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 0) return;
    const row = await tx.courierPayAddition.findFirstOrThrow({
      where: { deliveryId: facts.id, kind },
      include: WITH_DELIVERY,
    });
    await this.accruals.postAddition(tx, row);
    await this.audit.record(
      {
        actorType: 'SYSTEM',
        actorId: null,
        action: 'delivery.pay_addition_recorded',
        resourceType: 'courier_pay_addition',
        resourceId: row.id,
        metadata: {
          deliveryId: facts.id,
          courierId,
          kind,
          amountMinor: amountMinor.toString(),
          currency: facts.currency,
          ruleId: rule.id,
          ruleVersion: rule.version,
          details,
        },
      },
      tx,
    );
  }

  private async views(db: TransactionClient, rows: Row[]): Promise<CourierAdditionView[]> {
    const exponents = new Map<string, number>();
    for (const id of new Set(rows.map((r) => r.marketId))) {
      const market = await this.markets.get(id, db);
      exponents.set(id, market?.currencyExponent ?? 0);
    }
    const ids = rows.map((r) => r.id);
    const posted = await this.accruals.postedAdditions(db, ids);
    const reversals = await db.courierPayAdditionReversal.findMany({
      where: { additionId: { in: ids } },
      orderBy: { createdAt: 'asc' },
    });
    // The live one wins over an older rejected proposal.
    const reversalOf = new Map<string, ReversalRow>();
    for (const v of reversals) {
      const known = reversalOf.get(v.additionId);
      if (!known || known.status === 'REJECTED') reversalOf.set(v.additionId, v);
    }
    const reversalView = (v: ReversalRow | undefined): AdditionReversalView | null =>
      v
        ? {
            id: v.id,
            status: v.status as AdditionStatusValue,
            reason: v.reason,
            proposedBy: v.proposedBy,
            createdAt: v.createdAt,
            decidedBy: v.decidedBy,
            decidedAt: v.decidedAt,
            decisionNote: v.decisionNote,
          }
        : null;
    const numbers = await this.orderRefs.numbers(
      rows.map((r) => r.delivery.orderId),
      db,
    );
    return rows.map((r) => ({
      reversal: reversalView(reversalOf.get(r.id)),
      reversible:
        r.status === 'APPROVED' &&
        !posted.has(r.id) &&
        (reversalOf.get(r.id)?.status ?? 'REJECTED') === 'REJECTED',
      id: r.id,
      deliveryId: r.deliveryId,
      orderId: r.delivery.orderId,
      orderNumber: numbers.get(r.delivery.orderId) ?? '',
      courierId: r.courierId,
      marketId: r.marketId,
      currency: r.currency,
      currencyExponent: exponents.get(r.marketId) ?? 0,
      kind: r.kind as AdditionKindValue,
      amountMinor: r.amountMinor.toString(),
      ruleId: r.ruleId,
      ruleVersion: r.ruleVersion,
      details: (r.details as Record<string, unknown> | null) ?? null,
      reason: r.reason,
      status: r.status as AdditionStatusValue,
      proposedBy: r.proposedBy,
      createdAt: r.createdAt,
      decidedBy: r.decidedBy,
      decidedAt: r.decidedAt,
      decisionNote: r.decisionNote,
    }));
  }

  private async record(
    tx: TransactionClient,
    step: 'proposed' | 'approved' | 'rejected',
    row: Row,
    actor: Actor,
  ): Promise<void> {
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: `delivery.pay_addition_${step}`,
        resourceType: 'courier_pay_addition',
        resourceId: row.id,
        requestId: actor.ctx.requestId ?? null,
        metadata: {
          deliveryId: row.deliveryId,
          courierId: row.courierId,
          kind: row.kind,
          amountMinor: row.amountMinor.toString(),
          currency: row.currency,
          reason: row.reason,
          decisionNote: row.decisionNote,
        },
      },
      tx,
    );
    await this.outbox.append(tx, {
      eventType: `delivery.pay_addition_${step}`,
      aggregateType: 'courier_pay_addition',
      aggregateId: row.id,
      payload: { additionId: row.id, deliveryId: row.deliveryId },
    });
  }
}

/** An account can be both staff and courier: nobody proposes or decides pay for themselves. */
export function assertNotOwnPay(actorId: string, courierId: string): void {
  if (actorId === courierId.toLowerCase()) {
    throw new DomainError(
      'FORBIDDEN',
      'OWN_PAY_FORBIDDEN',
      'You cannot propose or decide pay for yourself.',
    );
  }
}
