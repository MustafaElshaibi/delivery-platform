import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  ADDITION_SCOPES,
  type AdditionContext,
  type AdditionRuleKind,
  additionScopeId,
  selectAdditionRule,
} from '../domain/courier-additions.js';
import { PayoutResolver } from './payout-resolver.js';

/** A rule row as the database returns it. */
export type AdditionRuleRow = Awaited<
  ReturnType<PrismaService['courierAdditionRule']['findFirstOrThrow']>
>;

/** The rate of each kind that applies to one courier's delivery (null: none). */
export interface AdditionTermIds {
  waitingRuleId: string | null;
  failedDeliveryRuleId: string | null;
  returnTripRuleId: string | null;
}

/** The same columns as stored on an offer and an assignment. */
export interface AdditionTermsSnapshot extends AdditionTermIds {
  /** Null on rows from before the snapshot existed: the rate is read when the pay is earned. */
  additionTermsAt: Date | null;
}

export const TERM_COLUMN = {
  WAITING_TIME: 'waitingRuleId',
  FAILED_DELIVERY: 'failedDeliveryRuleId',
  RETURN_TRIP: 'returnTripRuleId',
} as const satisfies Record<AdditionRuleKind, keyof AdditionTermIds>;

/** The rates a courier is shown before accepting (minor units, as strings). */
export interface AdditionTermsView {
  waiting: { perMinuteMinor: string; graceMinutes: number; capMinor: string | null } | null;
  failedDeliveryMinor: string | null;
  returnTripMinor: string | null;
}

/**
 * Resolves courier addition rates (T-DELIVERY-012, D-011): the courier's own approved rate, then
 * zone, city, market. Used when an offer or assignment takes its snapshot, and to read it back.
 * Rule values never change (database trigger), so a rule id is the rate that was shown.
 */
@Injectable()
export class AdditionRates {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: PayoutResolver,
  ) {}

  /** The rule of [kind] in force now in [context], or null. */
  async resolve(
    kind: AdditionRuleKind,
    context: AdditionContext,
    db: TransactionClient = this.prisma,
  ): Promise<AdditionRuleRow | null> {
    const clock = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const at = clock[0]!.now;
    const rows = await db.courierAdditionRule.findMany({
      where: {
        kind,
        marketId: context.marketId,
        status: 'APPROVED',
        OR: ADDITION_SCOPES.flatMap((scope) => {
          const scopeId = additionScopeId(context, scope);
          return scopeId ? [{ scope, scopeId }] : [];
        }),
        validFrom: { lte: at },
        AND: [{ OR: [{ validUntil: null }, { validUntil: { gt: at } }] }],
      },
    });
    return selectAdditionRule(rows, kind, context, at, {
      allowFixtures: this.payouts.allowFixtures,
    });
  }

  async termsFor(context: AdditionContext, db: TransactionClient): Promise<AdditionTermIds> {
    return {
      waitingRuleId: (await this.resolve('WAITING_TIME', context, db))?.id ?? null,
      failedDeliveryRuleId: (await this.resolve('FAILED_DELIVERY', context, db))?.id ?? null,
      returnTripRuleId: (await this.resolve('RETURN_TRIP', context, db))?.id ?? null,
    };
  }

  /** The amounts behind a snapshot, or null when it names no rate. */
  async view(
    terms: AdditionTermIds,
    db: TransactionClient = this.prisma,
  ): Promise<AdditionTermsView | null> {
    const ids = [terms.waitingRuleId, terms.failedDeliveryRuleId, terms.returnTripRuleId].filter(
      (id): id is string => id !== null,
    );
    if (ids.length === 0) return null;
    const rows = await db.courierAdditionRule.findMany({ where: { id: { in: ids } } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const of = (id: string | null) => (id ? byId.get(id) : undefined);
    const waiting = of(terms.waitingRuleId);
    return {
      waiting: waiting
        ? {
            perMinuteMinor: (waiting.perMinuteMinor ?? 0n).toString(),
            graceMinutes: waiting.graceMinutes ?? 0,
            capMinor: waiting.capMinor?.toString() ?? null,
          }
        : null,
      failedDeliveryMinor: of(terms.failedDeliveryRuleId)?.fixedMinor?.toString() ?? null,
      returnTripMinor: of(terms.returnTripRuleId)?.fixedMinor?.toString() ?? null,
    };
  }
}
