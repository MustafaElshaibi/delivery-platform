import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver, type PolicyContext } from '../../configuration/configuration.public.js';
import { straightLineDistance, type StraightLineDistance } from '../../../common/geo/distance.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  type DeliveryLegValue,
  type LegChangeReasonValue,
  storeLegExceeded,
} from '../domain/delivery-leg.js';
import { StoreDebts } from '../../store-debt/store-debt.public.js';
import { CashExposureService } from './cash-exposure.service.js';
import { StoreCouriers } from './store-couriers.js';
import { payoutNotConfigured } from '../domain/payout-rules.js';
import { DeliveryPinService } from './delivery-pin.service.js';
import { FulfilmentRegistry } from './fulfilment-port.js';
import { AdditionRates, type AdditionTermIds } from './addition-rates.js';
import { PayoutResolver, type ResolvedPayout } from './payout-resolver.js';

const NO_TERMS: AdditionTermIds = {
  waitingRuleId: null,
  failedDeliveryRuleId: null,
  returnTripRuleId: null,
};

interface Candidate {
  courierId: string;
  distance: StraightLineDistance;
}

/** Orders in these states can still receive a courier. */
const ORDER_OPEN_FOR_DELIVERY = ['ACCEPTED', 'PREPARING', 'READY'];

export const offerNotAvailable = () =>
  new DomainError('CONFLICT', 'OFFER_NOT_AVAILABLE', 'This offer is no longer available.');

/**
 * Dispatch (T-DELIVERY-003/004, D-008): sequential offers, one at a time per delivery and per
 * courier, on the database clock. Radii, offer expiry, location freshness and escalation are
 * business policies (`dispatch.*`, ADR-0012) resolved for the delivery's market, city and branch
 * at each step. Acceptance is one transaction that locks the order, the delivery and the courier,
 * and re-checks eligibility and the cash exposure limit (D-012).
 *
 * Courier pay (T-DELIVERY-010, D-011) is computed when an offer is made and stored on it, so the
 * courier sees it before accepting; acceptance copies it to the assignment, never recomputes it.
 * Without an applicable payout rule nobody is offered the delivery: it is escalated to Operations
 * with the reason PAYOUT_NOT_CONFIGURED, and offered as soon as Finance adds a rule.
 *
 * Each delivery is on one leg (D-014): STORE offers only the merchant's own couriers of that
 * branch, who are paid nothing by the platform and are not limited by the platform's cash limit;
 * PLATFORM offers platform couriers. A STORE_FIRST_THEN_PLATFORM delivery moves to the platform
 * leg, once and on the record, when no store courier takes it.
 */
@Injectable()
export class DispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxWriter,
    private readonly exposure: CashExposureService,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly policies: PolicyResolver,
    private readonly merchants: MerchantQueries,
    private readonly audit: AuditLogService,
    private readonly payouts: PayoutResolver,
    private readonly rates: AdditionRates,
    private readonly pins: DeliveryPinService,
    private readonly storeCouriers: StoreCouriers,
    private readonly storeDebts: StoreDebts,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DispatchService.name);
  }

  /** Policy context of a delivery: its market, its branch and the branch's city. */
  private async contextOf(
    tx: TransactionClient,
    d: { marketId: string; storeId: string },
  ): Promise<PolicyContext> {
    const store = await this.merchants.storeContext(d.storeId, tx);
    return {
      marketId: d.marketId,
      storeId: d.storeId,
      merchantId: store?.merchantId ?? null,
      cityId: store?.cityId ?? null,
    };
  }

  /** Courier pay of a delivery now: its zone, the branch's city, its market (null: no rule). */
  private async payoutOf(
    tx: TransactionClient,
    d: {
      marketId: string;
      serviceAreaId: string | null;
      pickupLat: number;
      pickupLng: number;
      dropoffLat: number;
      dropoffLng: number;
    },
    cityId: string | null,
  ): Promise<ResolvedPayout | null> {
    return this.payouts.resolve(
      { serviceAreaId: d.serviceAreaId, cityId, marketId: d.marketId },
      {
        pickup: { lat: d.pickupLat, lng: d.pickupLng },
        dropoff: { lat: d.dropoffLat, lng: d.dropoffLng },
      },
      tx,
    );
  }

  /** PENDING → SEARCHING once dispatch_at has passed, then the first offer. Idempotent. */
  async startDue(deliveryId: string): Promise<boolean> {
    const started = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: string; due: boolean }[]>`
        SELECT status, dispatch_at <= now() AS due FROM deliveries
         WHERE id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0];
      if (!d || d.status !== 'PENDING' || !d.due) return false;
      await tx.$executeRaw`
        UPDATE deliveries SET status = 'SEARCHING', version = version + 1,
               searching_since = now(), leg_started_at = now(), updated_at = now()
         WHERE id = ${deliveryId}::uuid`;
      await tx.deliveryStatusHistory.create({
        data: { deliveryId, fromStatus: 'PENDING', toStatus: 'SEARCHING', actorType: 'SYSTEM' },
      });
      return true;
    });
    if (started) await this.offerNext(deliveryId);
    return started;
  }

  /**
   * Offers the delivery to the best eligible courier of its leg, if it is SEARCHING and has no
   * PENDING offer. Escalates once after N offers or M minutes of searching. A STORE_FIRST
   * delivery whose store leg is over moves to the platform leg first. Returns the offer id or null.
   */
  async offerNext(deliveryId: string): Promise<string | null> {
    const result = await this.offerStep(deliveryId);
    return result === 'FELL_BACK' ? this.offerNext(deliveryId) : result;
  }

  private async offerStep(deliveryId: string): Promise<string | null | 'FELL_BACK'> {
    return this.prisma.$transaction(async (tx) => {
      // Falling back reads and writes the order's records: lock order is the order, then the
      // delivery. The leg only ever moves forward, so this peek cannot miss a case.
      const peek = await tx.delivery.findUnique({
        where: { id: deliveryId },
        select: { orderId: true, mode: true, leg: true },
      });
      if (!peek) return null;
      const mayFallBack = peek.mode === 'STORE_FIRST_THEN_PLATFORM' && peek.leg === 'STORE';
      if (mayFallBack) await this.fulfilment.get().lockOrder(tx, peek.orderId);
      const rows = await tx.$queryRaw<
        {
          status: string;
          orderId: string;
          marketId: string;
          storeId: string;
          expectedCashMinor: bigint;
          serviceAreaId: string | null;
          pickupLat: number;
          pickupLng: number;
          dropoffLat: number;
          dropoffLng: number;
          offersMade: number;
          escalatedAt: Date | null;
          searchingMinutes: number | null;
          legMinutes: number | null;
          leg: DeliveryLegValue;
          mode: string;
          pending: number;
        }[]
      >`
        SELECT d.status, d.order_id AS "orderId", d.market_id AS "marketId", d.store_id AS "storeId",
               d.expected_cash_minor AS "expectedCashMinor", d.pickup_lat AS "pickupLat",
               d.pickup_lng AS "pickupLng", d.service_area_id AS "serviceAreaId",
               d.dropoff_lat AS "dropoffLat", d.dropoff_lng AS "dropoffLng",
               d.offers_made AS "offersMade",
               d.escalated_at AS "escalatedAt",
               (EXTRACT(EPOCH FROM now() - d.searching_since) / 60)::float8 AS "searchingMinutes",
               (EXTRACT(EPOCH FROM now() - coalesce(d.leg_started_at, d.searching_since)) / 60)::float8
                 AS "legMinutes",
               d.leg, d.mode,
               (SELECT count(*)::int FROM delivery_offers o
                 WHERE o.delivery_id = d.id AND o.status = 'PENDING') AS pending
          FROM deliveries d WHERE d.id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0];
      if (!d || d.status !== 'SEARCHING' || d.pending > 0) return null;
      const ctx = await this.contextOf(tx, d);
      const escalation = await this.policies.require('dispatch.escalation', ctx, tx);
      const timing = await this.policies.require('dispatch.timing', ctx, tx);
      const radii = (await this.policies.require('dispatch.radii', ctx, tx)).stepsMeters;

      const onStoreLeg = d.leg === 'STORE';
      const merchantId = ctx.merchantId;
      if (!merchantId) throw new Error(`store ${d.storeId} of delivery ${deliveryId} is missing`);
      const fallBack = async (reason: LegChangeReasonValue) => {
        await this.moveLeg(tx, deliveryId, peek.orderId, reason, { type: 'SYSTEM', id: null });
        return 'FELL_BACK' as const;
      };
      // D-014: only a STORE_FIRST delivery leaves its store leg.
      const fallback = onStoreLeg && d.mode === 'STORE_FIRST_THEN_PLATFORM';
      if (fallback) {
        // D-074: a store at its debt limit does not keep more cash: the platform collects it.
        const debt = await this.storeDebts.effectFor(
          { merchantId, marketId: d.marketId, deliveryMode: 'STORE_FIRST_THEN_PLATFORM' },
          tx,
        );
        if (debt === 'SKIP_STORE_COURIERS') return fallBack('STORE_DEBT_LIMIT');
        if (!(await this.storeCouriers.serves({ merchantId, storeId: d.storeId }, tx))) {
          return fallBack('NO_STORE_COURIER');
        }
        const limit = await this.policies.require('dispatch.store_leg', ctx, tx);
        if (storeLegExceeded(limit, { offersMade: d.offersMade, minutes: d.legMinutes ?? 0 })) {
          return fallBack('STORE_LEG_TIMEOUT');
        }
      }

      const escalate = async (reason: string) => {
        await tx.delivery.update({
          where: { id: deliveryId },
          data: { escalatedAt: new Date(), escalationReason: reason },
        });
        await this.outbox.append(tx, {
          eventType: 'delivery.escalated',
          aggregateType: 'delivery',
          aggregateId: deliveryId,
          payload: { deliveryId, orderId: d.orderId, reason },
        });
      };

      // D-011: nobody is offered a delivery without knowing the pay. Operations sees why; the
      // sweep offers it once Finance has added a rule. Merchant couriers are paid by their
      // merchant: the store leg carries no platform pay.
      const payout = onStoreLeg ? null : await this.payoutOf(tx, d, ctx.cityId ?? null);
      if (!onStoreLeg && !payout) {
        if (!d.escalatedAt) await escalate('PAYOUT_NOT_CONFIGURED');
        this.logger.warn({ deliveryId }, 'No courier payout rule applies; delivery not offered');
        return null;
      }

      if (
        !d.escalatedAt &&
        (d.offersMade >= escalation.afterOffers ||
          (d.searchingMinutes ?? 0) >= escalation.afterMinutes)
      ) {
        await escalate(
          d.offersMade >= escalation.afterOffers ? 'OFFERS_EXHAUSTED' : 'SEARCH_TIMEOUT',
        );
      }

      // Skipped: couriers another delivery offered at the same moment (the partial unique index
      // allows one PENDING offer per courier) and, for cash on the platform leg, couriers whose
      // cash exposure would pass their limit (D-012), so offers are not wasted on them.
      const skipped: string[] = [];
      const search = {
        ...d,
        merchantId,
        radii,
        locationMaxAgeSeconds: timing.locationMaxAgeSeconds,
      };
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const candidate = await this.findCandidate(tx, deliveryId, search, skipped);
        if (!candidate) {
          if (fallback && (await this.declinedOnStoreLeg(tx, deliveryId))) {
            return fallBack('STORE_LEG_DECLINED');
          }
          return null;
        }
        if (
          !onStoreLeg &&
          d.expectedCashMinor > 0n &&
          (await this.exposureProblem(tx, candidate.courierId, deliveryId, d.marketId)) !== null
        ) {
          skipped.push(candidate.courierId);
          continue;
        }
        // D-011: the addition rates this courier is shown, fixed with the offer like the pay.
        const terms = onStoreLeg
          ? NO_TERMS
          : await this.rates.termsFor(
              {
                serviceAreaId: d.serviceAreaId,
                cityId: ctx.cityId ?? null,
                marketId: d.marketId,
                courierId: candidate.courierId,
              },
              tx,
            );
        const ttl = timing.offerTtlSeconds;
        const created = await tx.$queryRaw<{ id: string; expiresAt: Date }[]>`
          INSERT INTO delivery_offers (id, delivery_id, courier_id, leg, distance_m, expires_at,
                                       payout_minor, payout_rule_id, payout_rule_version,
                                       addition_terms_at, waiting_rule_id,
                                       failed_delivery_rule_id, return_trip_rule_id)
          VALUES (gen_random_uuid(), ${deliveryId}::uuid, ${candidate.courierId}::uuid,
                  ${d.leg}::"DeliveryLeg", ${candidate.distance.meters},
                  now() + make_interval(secs => ${ttl}), ${payout?.amountMinor ?? null},
                  ${payout?.ruleId ?? null}::uuid, ${payout?.ruleVersion ?? null},
                  CASE WHEN ${onStoreLeg}::boolean THEN NULL ELSE now() END,
                  ${terms.waitingRuleId}::uuid, ${terms.failedDeliveryRuleId}::uuid,
                  ${terms.returnTripRuleId}::uuid)
          ON CONFLICT DO NOTHING
          RETURNING id, expires_at AS "expiresAt"`;
        const offer = created[0];
        if (!offer) {
          skipped.push(candidate.courierId);
          continue;
        }
        await tx.delivery.update({
          where: { id: deliveryId },
          data: { offersMade: { increment: 1 } },
        });
        await this.outbox.append(tx, {
          eventType: 'delivery.offered',
          aggregateType: 'delivery',
          aggregateId: deliveryId,
          payload: {
            deliveryId,
            offerId: offer.id,
            courierId: candidate.courierId,
            expiresAt: offer.expiresAt.toISOString(),
          },
        });
        return offer.id;
      }
      return null;
    });
  }

  private async declinedOnStoreLeg(tx: TransactionClient, deliveryId: string): Promise<boolean> {
    const n = await tx.deliveryOffer.count({
      where: { deliveryId, leg: 'STORE', status: 'DECLINED' },
    });
    return n > 0;
  }

  /**
   * STORE → PLATFORM, inside the caller's transaction with the order and the delivery locked and
   * no pending offer: the leg's clock and counters restart, the delivery fee ownership moves to the
   * platform on the record (the customer total does not change), and `delivery.leg_changed` goes
   * out. The database allows the move once.
   */
  private async moveLeg(
    tx: TransactionClient,
    deliveryId: string,
    orderId: string,
    reason: LegChangeReasonValue,
    actor: { type: 'SYSTEM'; id: null } | { type: 'ADMIN'; id: string },
  ): Promise<number> {
    const moved = await tx.$queryRaw<{ version: number }[]>`
      UPDATE deliveries SET leg = 'PLATFORM', leg_started_at = now(), searching_since = now(),
             offers_made = 0, escalated_at = NULL, escalation_reason = NULL,
             version = version + 1, updated_at = now()
       WHERE id = ${deliveryId}::uuid AND leg = 'STORE' AND status = 'SEARCHING'
         AND courier_id IS NULL
       RETURNING version`;
    const version = moved[0]?.version;
    if (version === undefined) {
      throw new DomainError(
        'CONFLICT',
        'DELIVERY_NOT_ON_STORE_LEG',
        'This delivery is not waiting for a store courier.',
      );
    }
    const fee = await this.fulfilment.get().deliveryFee(tx, orderId);
    await tx.deliveryFeeOwnershipChange.create({
      data: {
        deliveryId,
        orderId,
        merchantId: fee.merchantId,
        fromOwner: 'MERCHANT',
        toOwner: 'PLATFORM',
        deliveryFeeMinor: fee.deliveryFeeMinor,
        currency: fee.currency,
        reason,
        actorType: actor.type,
        actorId: actor.id,
      },
    });
    await tx.deliveryStatusHistory.create({
      data: {
        deliveryId,
        fromStatus: 'SEARCHING',
        toStatus: 'SEARCHING',
        actorType: actor.type,
        actorId: actor.id,
        reasonCode: reason,
      },
    });
    await this.outbox.append(tx, {
      eventType: 'delivery.leg_changed',
      aggregateType: 'delivery',
      aggregateId: deliveryId,
      aggregateVersion: BigInt(version),
      payload: { deliveryId, orderId, fromLeg: 'STORE', toLeg: 'PLATFORM', reason },
    });
    return version;
  }

  /**
   * Staff move a STORE_FIRST delivery that is waiting for a store courier to the platform leg
   * (before assigning a platform courier, or instead of waiting). Audited.
   */
  async moveToPlatformLeg(
    deliveryId: string,
    input: { reason: string; expectedVersion: number },
    actor: { userId: string; requestId: string | null },
  ): Promise<{ deliveryId: string; leg: DeliveryLegValue; version: number }> {
    const note = input.reason.trim();
    if (note.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'A reason is required.');
    }
    const version = await this.prisma.$transaction(async (tx) => {
      const ref = await tx.delivery.findUnique({
        where: { id: deliveryId },
        select: { orderId: true },
      });
      if (!ref) {
        throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
      }
      const orderStatus = await this.fulfilment.get().lockOrder(tx, ref.orderId);
      const rows = await tx.$queryRaw<
        { status: string; leg: DeliveryLegValue; mode: string; version: number }[]
      >`
        SELECT status, leg, mode, version FROM deliveries WHERE id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0]!;
      if (
        d.mode !== 'STORE_FIRST_THEN_PLATFORM' ||
        d.leg !== 'STORE' ||
        d.status !== 'SEARCHING' ||
        !ORDER_OPEN_FOR_DELIVERY.includes(orderStatus)
      ) {
        throw new DomainError(
          'CONFLICT',
          'DELIVERY_NOT_ON_STORE_LEG',
          'Only a delivery still waiting for a store courier can move to platform couriers.',
        );
      }
      if (d.version !== input.expectedVersion) {
        throw new DomainError(
          'CONFLICT',
          'DELIVERY_VERSION_CONFLICT',
          'The delivery changed. Reload it and try again.',
        );
      }
      await tx.$executeRaw`
        UPDATE delivery_offers SET status = 'WITHDRAWN', responded_at = now()
         WHERE delivery_id = ${deliveryId}::uuid AND status = 'PENDING'`;
      const next = await this.moveLeg(tx, deliveryId, ref.orderId, 'STAFF', {
        type: 'ADMIN',
        id: actor.userId,
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'delivery.moved_to_platform_leg',
          resourceType: 'delivery',
          resourceId: deliveryId,
          requestId: actor.requestId,
          metadata: { orderId: ref.orderId, reason: note },
        },
        tx,
      );
      return next;
    });
    await this.offerNextSafely(deliveryId);
    return { deliveryId, leg: 'PLATFORM', version };
  }

  /** offerNext for follow-ups (decline, release, withdrawal): never fails the caller. */
  async offerNextSafely(deliveryId: string): Promise<void> {
    try {
      await this.offerNext(deliveryId);
    } catch (err) {
      // The sweep retries within ~30 s.
      this.logger.warn({ err, deliveryId }, 'Could not offer the delivery right away');
    }
  }

  /**
   * The best eligible courier within the smallest radius that has one (D-008 ranking: distance,
   * location freshness, longest idle, id). First pass: couriers never offered this delivery.
   * Second pass, only when nobody fresh is left: couriers whose earlier offer merely EXPIRED (never
   * those who declined it or released it), so a small market does not run out of couriers.
   */
  private async findCandidate(
    tx: TransactionClient,
    deliveryId: string,
    d: SearchArea,
    skip: readonly string[],
  ): Promise<Candidate | null> {
    for (const allowExpired of [false, true]) {
      for (const radius of d.radii) {
        const found = await this.candidateWithin(tx, deliveryId, d, radius, skip, allowExpired);
        if (found) return found;
      }
    }
    return null;
  }

  private async candidateWithin(
    tx: TransactionClient,
    deliveryId: string,
    d: SearchArea,
    radius: number,
    skip: readonly string[],
    allowExpired: boolean,
  ): Promise<Candidate | null> {
    const maxAge = d.locationMaxAgeSeconds;
    const rows = await tx.$queryRaw<{ courierId: string; distanceM: number }[]>`
      WITH store AS (
        SELECT extensions.ST_SetSRID(extensions.ST_MakePoint(${d.pickupLng}::float8, ${d.pickupLat}::float8), 4326)::extensions.geography AS g
      )
      SELECT cp.user_id AS "courierId",
             round(extensions.ST_Distance(store.g,
               extensions.ST_SetSRID(extensions.ST_MakePoint(cl.longitude, cl.latitude), 4326)::extensions.geography))::int
               AS "distanceM"
        FROM courier_profiles cp
        JOIN courier_locations cl ON cl.courier_id = cp.user_id
        CROSS JOIN store
       WHERE cp.market_id = ${d.marketId}::uuid
         AND cp.status = 'APPROVED' AND cp.availability = 'AVAILABLE'
         -- D-014: the leg's courier pool.
         AND ((${d.leg} = 'PLATFORM' AND cp.kind = 'PLATFORM')
              OR (${d.leg} = 'STORE' AND cp.kind = 'MERCHANT'
                  AND cp.employer_merchant_id = ${d.merchantId}::uuid
                  AND cp.employment_ended_at IS NULL
                  AND (cp.all_branches OR EXISTS (SELECT 1 FROM courier_profile_stores s
                        WHERE s.user_id = cp.user_id AND s.store_id = ${d.storeId}::uuid))))
         AND NOT (cp.user_id = ANY(${[...skip]}::uuid[]))
         AND cl.recorded_at >= now() - make_interval(secs => ${maxAge})
         AND extensions.ST_DWithin(store.g,
               extensions.ST_SetSRID(extensions.ST_MakePoint(cl.longitude, cl.latitude), 4326)::extensions.geography,
               ${radius}::float8)
         AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.courier_id = cp.user_id
                          AND x.status IN ('ASSIGNED', 'AT_STORE', 'PICKED_UP', 'EN_ROUTE'))
         -- Still holding goods of an unresolved failed delivery (D-009 custody).
         AND NOT EXISTS (SELECT 1 FROM delivery_assignments a WHERE a.courier_id = cp.user_id
                          AND a.status = 'ACTIVE')
         AND NOT EXISTS (SELECT 1 FROM delivery_offers o WHERE o.courier_id = cp.user_id
                          AND o.status = 'PENDING')
         AND NOT EXISTS (SELECT 1 FROM delivery_offers o WHERE o.courier_id = cp.user_id
                          AND o.delivery_id = ${deliveryId}::uuid AND o.leg = ${d.leg}::"DeliveryLeg"
                          AND (NOT ${allowExpired}::boolean OR o.status <> 'EXPIRED'))
         AND NOT EXISTS (SELECT 1 FROM delivery_assignments a WHERE a.courier_id = cp.user_id
                          AND a.delivery_id = ${deliveryId}::uuid AND a.leg = ${d.leg}::"DeliveryLeg"
                          AND a.status = 'RELEASED')
       ORDER BY "distanceM" ASC, cl.recorded_at DESC, cp.available_since ASC NULLS LAST, cp.user_id
       LIMIT 1`;
    const row = rows[0];
    return row ? { courierId: row.courierId, distance: straightLineDistance(row.distanceM) } : null;
  }

  /**
   * Atomic acceptance (delivery-lifecycle.md "Offers and atomic acceptance"). Locks, in order:
   * the order, the delivery, the courier. Exactly one courier can win a delivery.
   */
  async accept(courierId: string, offerId: string): Promise<{ deliveryId: string }> {
    return this.prisma.$transaction((tx) => this.acceptInTx(tx, courierId, offerId));
  }

  async acceptInTx(
    tx: TransactionClient,
    courierId: string,
    offerId: string,
  ): Promise<{ deliveryId: string }> {
    const offer = await tx.deliveryOffer.findFirst({
      where: { id: offerId, courierId },
      select: { deliveryId: true },
    });
    if (!offer) throw offerNotAvailable();
    return this.assignInTx(tx, {
      deliveryId: offer.deliveryId,
      courierId,
      offerId,
      actor: { type: 'COURIER', id: courierId },
    });
  }

  /**
   * T-DELIVERY-008: Operations assigns an escalated (or still searching) delivery to a chosen
   * courier. Same transaction and the same eligibility checks as an acceptance: staff may override
   * the ranking, never eligibility. Pending offers for the delivery are withdrawn. Audited.
   */
  async assignManually(
    deliveryId: string,
    courierId: string,
    reason: string,
    actor: { userId: string; requestId: string | null },
  ): Promise<{ deliveryId: string }> {
    const note = reason.trim();
    if (note.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'A reason is required.');
    }
    return this.prisma.$transaction(async (tx) => {
      const result = await this.assignInTx(tx, {
        deliveryId,
        courierId,
        offerId: null,
        actor: { type: 'ADMIN', id: actor.userId },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'delivery.assigned_manually',
          resourceType: 'delivery',
          resourceId: deliveryId,
          requestId: actor.requestId,
          metadata: { courierId, reason: note },
        },
        tx,
      );
      return result;
    });
  }

  private async assignInTx(
    tx: TransactionClient,
    input: {
      deliveryId: string;
      courierId: string;
      offerId: string | null;
      actor: { type: 'COURIER' | 'ADMIN'; id: string };
    },
  ): Promise<{ deliveryId: string }> {
    const { deliveryId, courierId, offerId } = input;
    const ref = await tx.delivery.findUnique({
      where: { id: deliveryId },
      select: { orderId: true },
    });
    if (!ref) {
      throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
    }
    const orderStatus = await this.fulfilment.get().lockOrder(tx, ref.orderId);
    const locked = await tx.$queryRaw<{ status: string; leg: DeliveryLegValue }[]>`
      SELECT status, leg FROM deliveries WHERE id = ${deliveryId}::uuid FOR UPDATE`;
    if (locked[0]?.status !== 'SEARCHING') {
      if (offerId) throw offerNotAvailable();
      throw new DomainError(
        'CONFLICT',
        'DELIVERY_ALREADY_ASSIGNED',
        'This delivery is not waiting for a courier.',
        [{ field: 'status', issue: locked[0]?.status ?? 'unknown' }],
      );
    }
    const courier = await this.lockCourier(tx, courierId);
    const { leg } = locked[0]!;

    if (offerId) {
      const taken = await tx.$executeRaw`
        UPDATE delivery_offers SET status = 'ACCEPTED', responded_at = now()
         WHERE id = ${offerId}::uuid AND courier_id = ${courierId}::uuid
           AND status = 'PENDING' AND expires_at > now() AND leg = ${leg}::"DeliveryLeg"`;
      if (taken !== 1) throw offerNotAvailable();
    }
    if (!ORDER_OPEN_FOR_DELIVERY.includes(orderStatus)) throw offerNotAvailable();
    const market = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { marketId: true, storeId: true, expectedCashMinor: true },
    });
    await this.assertEligible(tx, courier, {
      courierId,
      deliveryId,
      leg,
      storeId: market.storeId,
      marketId: market.marketId,
      expectedCashMinor: market.expectedCashMinor,
      byOffer: offerId !== null,
    });

    if (!offerId) {
      // Manual assignment: nobody else keeps an offer for this delivery, and the courier's own
      // pending offer elsewhere is withdrawn (one delivery at a time).
      await tx.$executeRaw`
        UPDATE delivery_offers SET status = 'WITHDRAWN', responded_at = now()
         WHERE status = 'PENDING'
           AND (delivery_id = ${deliveryId}::uuid OR courier_id = ${courierId}::uuid)`;
    }
    // D-011: the pay the courier saw on the offer or, for a manual assignment, the pay now.
    // Copied, never recomputed, so a rule change while the offer was open cannot alter it.
    let payout: ResolvedPayout | null;
    if (leg === 'STORE') {
      payout = null;
    } else if (offerId) {
      const shown = await tx.deliveryOffer.findUniqueOrThrow({
        where: { id: offerId },
        select: { payoutMinor: true, payoutRuleId: true, payoutRuleVersion: true },
      });
      payout =
        shown.payoutMinor !== null && shown.payoutRuleId && shown.payoutRuleVersion !== null
          ? {
              amountMinor: shown.payoutMinor,
              ruleId: shown.payoutRuleId,
              ruleVersion: shown.payoutRuleVersion,
            }
          : null;
    } else {
      payout = await this.payoutNow(tx, deliveryId);
    }
    // D-011: the addition rates, exactly as shown (an offer made before they were stored keeps
    // none: its pay uses the rate in force when earned, as before).
    const terms =
      leg === 'STORE'
        ? {}
        : offerId
          ? await tx.deliveryOffer.findUniqueOrThrow({
              where: { id: offerId },
              select: {
                additionTermsAt: true,
                waitingRuleId: true,
                failedDeliveryRuleId: true,
                returnTripRuleId: true,
              },
            })
          : await this.additionTermsNow(tx, deliveryId, courierId);
    const assignment = await tx.deliveryAssignment.create({
      data: {
        ...terms,
        deliveryId,
        courierId,
        offerId,
        leg,
        payoutMinor: payout?.amountMinor ?? null,
        payoutRuleId: payout?.ruleId ?? null,
        payoutRuleVersion: payout?.ruleVersion ?? null,
      },
    });
    const assigned = await tx.$executeRaw`
      UPDATE deliveries SET status = 'ASSIGNED', courier_id = ${courierId}::uuid,
             assignment_id = ${assignment.id}::uuid, version = version + 1, updated_at = now()
       WHERE id = ${deliveryId}::uuid AND status = 'SEARCHING' AND courier_id IS NULL`;
    if (assigned !== 1) {
      throw new DomainError(
        'CONFLICT',
        'DELIVERY_ALREADY_ASSIGNED',
        'This delivery is not waiting for a courier.',
      );
    }
    await tx.deliveryStatusHistory.create({
      data: {
        deliveryId,
        fromStatus: 'SEARCHING',
        toStatus: 'ASSIGNED',
        actorType: input.actor.type,
        actorId: input.actor.id,
        reasonCode: offerId ? null : 'MANUAL_ASSIGNMENT',
      },
    });
    // D-025: a delivery that needs a PIN gets a fresh confirmation for this assignment.
    await this.pins.openForAssignment(tx, { deliveryId, assignmentId: assignment.id });
    const { orderId } = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { orderId: true },
    });
    await this.outbox.append(tx, {
      eventType: 'delivery.assigned',
      aggregateType: 'delivery',
      aggregateId: deliveryId,
      payload: { deliveryId, orderId, courierId, assignmentId: assignment.id, manual: !offerId },
    });
    return { deliveryId };
  }

  /** Locks the courier's row, so parallel assignments to one courier run one at a time. */
  async lockCourier(tx: TransactionClient, courierId: string): Promise<LockedCourier | undefined> {
    const rows = await tx.$queryRaw<LockedCourier[]>`
      SELECT status, availability, market_id AS "marketId", kind,
             employer_merchant_id AS "employerMerchantId", all_branches AS "allBranches",
             employment_ended_at AS "employmentEndedAt",
             ARRAY(SELECT s.store_id::text FROM courier_profile_stores s
                    WHERE s.user_id = courier_profiles.user_id) AS "storeIds"
        FROM courier_profiles
       WHERE user_id = ${courierId}::uuid FOR UPDATE`;
    return rows[0];
  }

  /**
   * Whether the (locked) courier may take this delivery: approved, online in its market, of the
   * delivery's leg (and on the store leg, of the branch), holding nothing else and, on the platform
   * leg, within the cash limit. Acceptance, manual assignment and reassignment after pickup all
   * use it.
   */
  async assertEligible(
    tx: TransactionClient,
    courier: LockedCourier | undefined,
    input: {
      courierId: string;
      deliveryId: string;
      marketId: string;
      storeId: string;
      leg: DeliveryLegValue;
      expectedCashMinor: bigint;
      byOffer: boolean;
    },
  ): Promise<void> {
    if (
      courier?.status !== 'APPROVED' ||
      courier.availability !== 'AVAILABLE' ||
      courier.marketId !== input.marketId
    ) {
      throw new DomainError(
        'FORBIDDEN',
        'COURIER_NOT_ELIGIBLE',
        input.byOffer
          ? 'Go online to accept deliveries.'
          : 'This courier is not online in this market.',
      );
    }
    if (!(await this.servesLeg(tx, courier, input.leg, input.storeId))) {
      throw new DomainError(
        'FORBIDDEN',
        'COURIER_NOT_ELIGIBLE',
        input.leg === 'STORE'
          ? "Only the branch's own couriers can take this delivery."
          : 'Only platform couriers can take this delivery.',
      );
    }
    const holding = await tx.deliveryAssignment.count({
      where: { courierId: input.courierId, status: 'ACTIVE' },
    });
    if (holding > 0) {
      throw new DomainError(
        'CONFLICT',
        'COURIER_HAS_ACTIVE_DELIVERY',
        'Finish (or hand back) the current delivery first.',
      );
    }
    // The platform's cash limit is about platform custody; merchant cash is the merchant's.
    if (input.leg === 'PLATFORM' && input.expectedCashMinor > 0n) {
      const problem = await this.exposureProblem(
        tx,
        input.courierId,
        input.deliveryId,
        input.marketId,
      );
      if (problem) throw problem;
    }
  }

  private async servesLeg(
    tx: TransactionClient,
    courier: LockedCourier,
    leg: DeliveryLegValue,
    storeId: string,
  ): Promise<boolean> {
    if (leg === 'PLATFORM') return courier.kind === 'PLATFORM';
    const store = await this.merchants.storeContext(storeId, tx);
    return (
      courier.kind === 'MERCHANT' &&
      courier.employmentEndedAt === null &&
      courier.employerMerchantId === store?.merchantId &&
      (courier.allBranches || courier.storeIds.includes(storeId))
    );
  }

  /** The pay a courier assigned by staff gets: the rule that applies now (D-011), or refusal. */
  async payoutNow(tx: TransactionClient, deliveryId: string): Promise<ResolvedPayout> {
    const d = await tx.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    const ctx = await this.contextOf(tx, d);
    const payout = await this.payoutOf(tx, d, ctx.cityId ?? null);
    if (!payout) throw payoutNotConfigured();
    return payout;
  }

  /** The addition rates a courier assigned by staff gets: those in force now. */
  async additionTermsNow(tx: TransactionClient, deliveryId: string, courierId: string) {
    const d = await tx.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    const ctx = await this.contextOf(tx, d);
    const terms = await this.rates.termsFor(
      {
        serviceAreaId: d.serviceAreaId,
        cityId: ctx.cityId ?? null,
        marketId: d.marketId,
        courierId,
      },
      tx,
    );
    const clock = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return { ...terms, additionTermsAt: clock[0]!.now };
  }

  /**
   * The courier went offline or was suspended: their pending offer is withdrawn at once (instead of
   * waiting for the TTL) and the delivery is offered to someone else.
   */
  async withdrawOffersOf(courierId: string): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ deliveryId: string }[]>`
      UPDATE delivery_offers SET status = 'WITHDRAWN', responded_at = now()
       WHERE courier_id = ${courierId}::uuid AND status = 'PENDING'
       RETURNING delivery_id AS "deliveryId"`;
    for (const r of rows) await this.offerNextSafely(r.deliveryId);
  }

  async decline(courierId: string, offerId: string): Promise<void> {
    const deliveryId = await this.prisma.$transaction(async (tx) => {
      const offer = await tx.deliveryOffer.findFirst({
        where: { id: offerId, courierId, status: 'PENDING' },
        select: { deliveryId: true },
      });
      if (!offer) throw offerNotAvailable();
      const changed = await tx.$executeRaw`
        UPDATE delivery_offers SET status = 'DECLINED', responded_at = now()
         WHERE id = ${offerId}::uuid AND status = 'PENDING'`;
      if (changed !== 1) throw offerNotAvailable();
      return offer.deliveryId;
    });
    await this.offerNextSafely(deliveryId);
  }

  /** Offer TTL passed (job or sweeper): EXPIRED, then the next courier. Idempotent. */
  async expireOffer(offerId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ deliveryId: string }[]>`
      UPDATE delivery_offers SET status = 'EXPIRED', responded_at = now()
       WHERE id = ${offerId}::uuid AND status = 'PENDING' AND expires_at <= now()
       RETURNING delivery_id AS "deliveryId"`;
    if (!rows[0]) return false;
    await this.offerNextSafely(rows[0].deliveryId);
    return true;
  }

  /** Recovery sweep (~30 s): due deliveries start, overdue offers expire, idle searches retry. */
  async sweep(): Promise<{ started: number; expired: number; offered: number; failed: number }> {
    const result = { started: 0, expired: 0, offered: 0, failed: 0 };
    const each = async (ids: { id: string }[], step: (id: string) => Promise<void>) => {
      for (const { id } of ids) {
        try {
          await step(id);
        } catch (err) {
          result.failed += 1;
          this.logger.warn({ err, id }, 'Dispatch sweep step failed; retried next sweep');
        }
      }
    };
    const due = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM deliveries WHERE status = 'PENDING'
         AND dispatch_at <= now() ORDER BY dispatch_at LIMIT 100`;
    await each(due, async (id) => {
      if (await this.startDue(id)) result.started += 1;
    });
    const overdue = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM delivery_offers WHERE status = 'PENDING' AND expires_at <= now()
       ORDER BY expires_at LIMIT 200`;
    await each(overdue, async (id) => {
      if (await this.expireOffer(id)) result.expired += 1;
    });
    const idle = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT d.id FROM deliveries d WHERE d.status = 'SEARCHING'
         AND NOT EXISTS (SELECT 1 FROM delivery_offers o WHERE o.delivery_id = d.id AND o.status = 'PENDING')
       ORDER BY d.searching_since LIMIT 100`;
    await each(idle, async (id) => {
      if (await this.offerNext(id)) result.offered += 1;
    });
    return result;
  }

  /**
   * D-012 cash exposure, for cash deliveries only: cash the courier collected and has not handed in
   * yet, plus the expected cash of their active deliveries, plus this delivery's, against the
   * effective limit (courier override, else the market default; policy `courier.cash_limit`).
   * Without a configured limit, cash deliveries are refused (no silent unlimited default). Read in
   * the caller's transaction, with the courier row locked at acceptance, so parallel acceptances
   * cannot pass the limit. Returns the refusal, or null when the courier may take it.
   */
  async exposureProblem(
    tx: TransactionClient,
    courierId: string,
    deliveryId: string,
    marketId: string,
  ): Promise<DomainError | null> {
    const policy = await this.policies.get('courier.cash_limit', { marketId, courierId }, tx);
    if (!policy) {
      return new DomainError(
        'RULE_VIOLATION',
        'CASH_LIMIT_NOT_CONFIGURED',
        'Cash deliveries are not available: no courier cash limit is configured for this market.',
      );
    }
    const limit = BigInt(policy.limit.amountMinor);
    const current = await this.exposure.of(courierId, marketId, tx);
    const thisOne = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { expectedCashMinor: true },
    });
    const exposure = current.exposureMinor + thisOne.expectedCashMinor;
    if (exposure <= limit) return null;
    return new DomainError(
      'RULE_VIOLATION',
      'CASH_EXPOSURE_LIMIT',
      'You are holding too much cash. Hand it over before taking new cash deliveries.',
      [{ issue: `exposure ${exposure} > limit ${limit}` }],
    );
  }
}

interface LockedCourier {
  status: string;
  availability: string;
  marketId: string;
  kind: 'PLATFORM' | 'MERCHANT';
  employerMerchantId: string | null;
  allBranches: boolean;
  employmentEndedAt: Date | null;
  storeIds: string[];
}

interface SearchArea {
  marketId: string;
  storeId: string;
  merchantId: string;
  leg: DeliveryLegValue;
  pickupLat: number;
  pickupLng: number;
  radii: readonly number[];
  locationMaxAgeSeconds: number;
}
