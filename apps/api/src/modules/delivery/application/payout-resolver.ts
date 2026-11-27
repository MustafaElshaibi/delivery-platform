import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { haversineKm } from '../domain/location-rules.js';
import {
  PAYOUT_SCOPES,
  type PayoutContext,
  payoutAmount,
  payoutScopeId,
  selectPayoutRule,
} from '../domain/payout-rules.js';

/** The pay of one delivery and the rule version it came from (snapshotted on offers). */
export interface ResolvedPayout {
  amountMinor: bigint;
  ruleId: string;
  ruleVersion: number;
}

/** Straight-line branch → drop-off distance in whole metres (shown on offers, used for pay). */
export function tripDistanceM(
  pickup: { lat: number; lng: number },
  dropoff: { lat: number; lng: number },
): number {
  return Math.round(haversineKm(pickup, dropoff) * 1000);
}

/**
 * Resolves courier pay for a delivery (T-DELIVERY-010, D-011) from `courier_payout_rules`: zone,
 * then city, then market. Called when an offer is made (the courier sees the amount before
 * accepting) and at manual assignment. Returns null when no rule applies; callers decide (dispatch
 * escalates instead of offering; manual assignment is refused). Fixtures never in production.
 */
@Injectable()
export class PayoutResolver {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  get allowFixtures(): boolean {
    return this.env.NODE_ENV !== 'production';
  }

  async resolve(
    context: PayoutContext,
    trip: { pickup: { lat: number; lng: number }; dropoff: { lat: number; lng: number } },
    db: TransactionClient = this.prisma,
  ): Promise<ResolvedPayout | null> {
    const clock = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const at = clock[0]!.now;
    const rows = await db.courierPayoutRule.findMany({
      where: {
        marketId: context.marketId,
        OR: PAYOUT_SCOPES.flatMap((scope) => {
          const scopeId = payoutScopeId(context, scope);
          return scopeId ? [{ scope, scopeId }] : [];
        }),
        validFrom: { lte: at },
        AND: [{ OR: [{ validUntil: null }, { validUntil: { gt: at } }] }],
      },
    });
    const rule = selectPayoutRule(rows, context, at, { allowFixtures: this.allowFixtures });
    if (!rule) return null;
    return {
      amountMinor: payoutAmount(rule, tripDistanceM(trip.pickup, trip.dropoff)),
      ruleId: rule.id,
      ruleVersion: rule.version,
    };
  }
}
