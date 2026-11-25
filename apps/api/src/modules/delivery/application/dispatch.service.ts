import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PaymentsService } from '../../payments/payments.public.js';
import { ACTIVE_STATUSES } from '../domain/delivery-state.js';
import { FulfilmentRegistry } from './fulfilment-port.js';

interface Candidate {
  courierId: string;
  distanceM: number;
}

/** Orders in these states can still receive a courier. */
const ORDER_OPEN_FOR_DELIVERY = ['ACCEPTED', 'PREPARING', 'READY'];

export const offerNotAvailable = () =>
  new DomainError('CONFLICT', 'OFFER_NOT_AVAILABLE', 'This offer is no longer available.');

/**
 * Dispatch (T-DELIVERY-003/004, D-008): sequential offers, one at a time per delivery and per
 * courier, 45 s TTL on the database clock, radius 3 km → 5 km (→ configured maximum), fresh
 * locations only, escalation after N offers or M minutes. Acceptance is one transaction that
 * locks the order, the delivery and the courier, and re-checks eligibility and cash exposure.
 *
 * Platform-courier deliveries only for now: merchant-courier modes wait for merchant couriers
 * (D-014) and are never switched to platform couriers silently (fee ownership, payments §4.4).
 */
@Injectable()
export class DispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxWriter,
    private readonly payments: PaymentsService,
    private readonly fulfilment: FulfilmentRegistry,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly audit: AuditLogService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DispatchService.name);
  }

  private get radii(): number[] {
    const steps = [...this.env.DISPATCH_RADII_METERS];
    const max = this.env.DISPATCH_MAX_RADIUS_METERS;
    if (max !== undefined && max > steps[steps.length - 1]!) steps.push(max);
    return steps;
  }

  /** PENDING → SEARCHING once dispatch_at has passed, then the first offer. Idempotent. */
  async startDue(deliveryId: string): Promise<boolean> {
    const started = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: string; due: boolean; mode: string }[]>`
        SELECT status, dispatch_at <= now() AS due, mode FROM deliveries
         WHERE id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0];
      if (!d || d.status !== 'PENDING' || !d.due || d.mode !== 'PLATFORM_ONLY') return false;
      await tx.$executeRaw`
        UPDATE deliveries SET status = 'SEARCHING', version = version + 1,
               searching_since = now(), updated_at = now()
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
   * Offers the delivery to the best eligible courier, if it is SEARCHING and has no PENDING
   * offer. Escalates once after N offers or M minutes of searching. Returns the offer id or null.
   */
  async offerNext(deliveryId: string): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          status: string;
          marketId: string;
          pickupLat: number;
          pickupLng: number;
          offersMade: number;
          escalatedAt: Date | null;
          searchingMinutes: number | null;
          pending: number;
        }[]
      >`
        SELECT d.status, d.market_id AS "marketId", d.pickup_lat AS "pickupLat",
               d.pickup_lng AS "pickupLng", d.offers_made AS "offersMade",
               d.escalated_at AS "escalatedAt",
               (EXTRACT(EPOCH FROM now() - d.searching_since) / 60)::float8 AS "searchingMinutes",
               (SELECT count(*)::int FROM delivery_offers o
                 WHERE o.delivery_id = d.id AND o.status = 'PENDING') AS pending
          FROM deliveries d WHERE d.id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0];
      if (!d || d.status !== 'SEARCHING' || d.pending > 0) return null;

      if (
        !d.escalatedAt &&
        (d.offersMade >= this.env.DISPATCH_ESCALATE_AFTER_OFFERS ||
          (d.searchingMinutes ?? 0) >= this.env.DISPATCH_ESCALATE_AFTER_MINUTES)
      ) {
        const reason =
          d.offersMade >= this.env.DISPATCH_ESCALATE_AFTER_OFFERS
            ? 'OFFERS_EXHAUSTED'
            : 'SEARCH_TIMEOUT';
        await tx.delivery.update({
          where: { id: deliveryId },
          data: { escalatedAt: new Date(), escalationReason: reason },
        });
        await this.outbox.append(tx, {
          eventType: 'delivery.escalated',
          aggregateType: 'delivery',
          aggregateId: deliveryId,
          payload: { deliveryId, reason },
        });
      }

      // Another delivery may offer the same courier at the same moment: the partial unique index
      // (one PENDING offer per courier) refuses the second insert, so skip that courier.
      const skipped: string[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const candidate = await this.findCandidate(tx, deliveryId, d, skipped);
        if (!candidate) return null;
        const ttl = this.env.DISPATCH_OFFER_TTL_SECONDS;
        const created = await tx.$queryRaw<{ id: string; expiresAt: Date }[]>`
          INSERT INTO delivery_offers (id, delivery_id, courier_id, distance_m, expires_at)
          VALUES (gen_random_uuid(), ${deliveryId}::uuid, ${candidate.courierId}::uuid,
                  ${candidate.distanceM}, now() + make_interval(secs => ${ttl}))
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
    d: { marketId: string; pickupLat: number; pickupLng: number },
    skip: readonly string[],
  ): Promise<Candidate | null> {
    for (const allowExpired of [false, true]) {
      for (const radius of this.radii) {
        const found = await this.candidateWithin(tx, deliveryId, d, radius, skip, allowExpired);
        if (found) return found;
      }
    }
    return null;
  }

  private async candidateWithin(
    tx: TransactionClient,
    deliveryId: string,
    d: { marketId: string; pickupLat: number; pickupLng: number },
    radius: number,
    skip: readonly string[],
    allowExpired: boolean,
  ): Promise<Candidate | null> {
    const maxAge = this.env.DISPATCH_LOCATION_MAX_AGE_SECONDS;
    const rows = await tx.$queryRaw<Candidate[]>`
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
                          AND o.delivery_id = ${deliveryId}::uuid
                          AND (NOT ${allowExpired}::boolean OR o.status <> 'EXPIRED'))
         AND NOT EXISTS (SELECT 1 FROM delivery_assignments a WHERE a.courier_id = cp.user_id
                          AND a.delivery_id = ${deliveryId}::uuid AND a.status = 'RELEASED')
       ORDER BY "distanceM" ASC, cl.recorded_at DESC, cp.available_since ASC NULLS LAST, cp.user_id
       LIMIT 1`;
    return rows[0] ?? null;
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
    const locked = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM deliveries WHERE id = ${deliveryId}::uuid FOR UPDATE`;
    if (locked[0]?.status !== 'SEARCHING') {
      if (offerId) throw offerNotAvailable();
      throw new DomainError(
        'CONFLICT',
        'DELIVERY_ALREADY_ASSIGNED',
        'This delivery is not waiting for a courier.',
        [{ field: 'status', issue: locked[0]?.status ?? 'unknown' }],
      );
    }
    const courier = await tx.$queryRaw<
      { status: string; availability: string; marketId: string }[]
    >`
      SELECT status, availability, market_id AS "marketId" FROM courier_profiles
       WHERE user_id = ${courierId}::uuid FOR UPDATE`;

    if (offerId) {
      const taken = await tx.$executeRaw`
        UPDATE delivery_offers SET status = 'ACCEPTED', responded_at = now()
         WHERE id = ${offerId}::uuid AND courier_id = ${courierId}::uuid
           AND status = 'PENDING' AND expires_at > now()`;
      if (taken !== 1) throw offerNotAvailable();
    }
    if (!ORDER_OPEN_FOR_DELIVERY.includes(orderStatus)) throw offerNotAvailable();
    const market = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { marketId: true },
    });
    if (
      courier[0]?.status !== 'APPROVED' ||
      courier[0].availability !== 'AVAILABLE' ||
      courier[0].marketId !== market.marketId
    ) {
      throw new DomainError(
        'FORBIDDEN',
        'COURIER_NOT_ELIGIBLE',
        offerId ? 'Go online to accept deliveries.' : 'This courier is not online in this market.',
      );
    }
    const holding = await tx.deliveryAssignment.count({ where: { courierId, status: 'ACTIVE' } });
    if (holding > 0) {
      throw new DomainError(
        'CONFLICT',
        'COURIER_HAS_ACTIVE_DELIVERY',
        'Finish (or hand back) the current delivery first.',
      );
    }
    await this.assertExposure(tx, courierId, deliveryId);

    if (!offerId) {
      // Manual assignment: nobody else keeps an offer for this delivery, and the courier's own
      // pending offer elsewhere is withdrawn (one delivery at a time).
      await tx.$executeRaw`
        UPDATE delivery_offers SET status = 'WITHDRAWN', responded_at = now()
         WHERE status = 'PENDING'
           AND (delivery_id = ${deliveryId}::uuid OR courier_id = ${courierId}::uuid)`;
    }
    const assignment = await tx.deliveryAssignment.create({
      data: { deliveryId, courierId, offerId },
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
    await this.outbox.append(tx, {
      eventType: 'delivery.assigned',
      aggregateType: 'delivery',
      aggregateId: deliveryId,
      payload: { deliveryId, courierId, assignmentId: assignment.id, manual: !offerId },
    });
    return { deliveryId };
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
      SELECT id FROM deliveries WHERE status = 'PENDING' AND mode = 'PLATFORM_ONLY'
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
   * D-012 cash exposure: cash the courier holds (collected, not yet remitted — remittance is
   * Phase 8, so all collected cash counts) + expected cash of their active deliveries + this
   * delivery's. Blocks only when COURIER_CASH_EXPOSURE_LIMIT_MINOR is configured (no value
   * approved). Runs with the courier row locked, so parallel acceptances cannot bypass it.
   */
  private async assertExposure(
    tx: TransactionClient,
    courierId: string,
    deliveryId: string,
  ): Promise<void> {
    const limit = this.env.COURIER_CASH_EXPOSURE_LIMIT_MINOR;
    if (limit === undefined) return;
    const active = await tx.delivery.aggregate({
      where: { courierId, status: { in: [...ACTIVE_STATUSES] } },
      _sum: { expectedCashMinor: true },
    });
    const delivered = await tx.delivery.findMany({
      where: { courierId, status: 'DELIVERED' },
      select: { orderId: true },
    });
    const held = await this.payments.collectedCash(
      tx,
      delivered.map((x) => x.orderId),
    );
    const thisOne = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { expectedCashMinor: true },
    });
    const exposure = held + (active._sum.expectedCashMinor ?? 0n) + thisOne.expectedCashMinor;
    if (exposure > limit) {
      throw new DomainError(
        'RULE_VIOLATION',
        'CASH_EXPOSURE_LIMIT',
        'You are holding too much cash. Hand it over before taking new cash deliveries.',
        [{ issue: `exposure ${exposure} > limit ${limit}` }],
      );
    }
  }
}
