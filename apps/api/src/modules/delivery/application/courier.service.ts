import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { CityQueries } from '../../geo/geo.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { straightLineDistance } from '../../../common/geo/distance.js';
import {
  AccountQueries,
  CourierAccountCommands,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { clampRecordedAt, classifyFix } from '../domain/location-rules.js';
import { lockCourierProfile } from './courier-profile-lock.js';
import { DeliveryService } from './delivery.service.js';
import { DispatchService } from './dispatch.service.js';
import { TrackingService } from './tracking.service.js';

export type CourierStatusValue = 'APPLIED' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
export type VehicleTypeValue = 'MOTORCYCLE' | 'CAR' | 'BICYCLE' | 'ON_FOOT';
export type CourierDecision = 'approve' | 'reject' | 'suspend' | 'reinstate';
export type CourierKindValue = 'PLATFORM' | 'MERCHANT';

export interface CourierView {
  userId: string;
  displayName: string;
  phone: string | null;
  cityId: string;
  status: CourierStatusValue;
  availability: 'OFFLINE' | 'AVAILABLE';
  vehicleType: VehicleTypeValue;
  statusReason: string | null;
  decidedAt: Date | null;
  location: { lat: number; lng: number; recordedAt: Date } | null;
  createdAt: Date;
  /** MERCHANT couriers work for one merchant only (D-014). */
  kind: CourierKindValue;
  employerMerchantId: string | null;
  employerName: string | null;
  employmentEndedAt: Date | null;
}

export interface AssignableCourierView {
  courierId: string;
  displayName: string;
  phone: string | null;
  vehicleType: VehicleTypeValue;
  /** Approximate straight-line metres from the store; null without a location. */
  distanceM: number | null;
  locationAt: Date | null;
  /** Holds an offer for another delivery (a manual assignment withdraws it). */
  pendingOffer: boolean;
  kind: CourierKindValue;
  employerMerchantId: string | null;
  employerName: string | null;
}

export interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

/** Allowed decisions per status (D-022: application → approval; suspension is reversible). */
const DECISIONS: Record<CourierDecision, { from: CourierStatusValue[]; to: CourierStatusValue }> = {
  approve: { from: ['APPLIED'], to: 'APPROVED' },
  reject: { from: ['APPLIED'], to: 'REJECTED' },
  suspend: { from: ['APPROVED'], to: 'SUSPENDED' },
  reinstate: { from: ['SUSPENDED'], to: 'APPROVED' },
};

const notFound = () =>
  new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.');

/**
 * Courier profiles (T-DELIVERY-001/002, D-022): platform couriers' applications, Operations
 * decisions for every courier (merchant couriers are created by MerchantCourierService),
 * availability and location intake. Every decision is audited. The COURIER role (and so the
 * courier app) follows the APPROVED status through identity's CourierAccountCommands.
 */
@Injectable()
export class CourierService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly cities: CityQueries,
    private readonly accounts: AccountQueries,
    private readonly roles: CourierAccountCommands,
    private readonly deliveries: DeliveryService,
    private readonly dispatch: DispatchService,
    private readonly merchants: MerchantQueries,
    private readonly tracking: TrackingService,
    private readonly outbox: OutboxWriter,
  ) {}

  /**
   * A phone-verified account applies for a city as a platform courier: the first time, after a
   * rejection, or after a merchant ended its employment.
   */
  async apply(
    userId: string,
    input: { cityId: string; vehicleType: VehicleTypeValue },
    ctx: RequestContext,
  ): Promise<CourierView> {
    const contact = await this.accounts.contact(userId);
    if (!contact?.phoneVerified) {
      throw new DomainError(
        'FORBIDDEN',
        'PHONE_NOT_VERIFIED',
        'Verify your phone number before applying.',
      );
    }
    const city = await this.cities.get(input.cityId);
    if (!city?.active || !city.marketId) {
      throw new DomainError('NOT_FOUND', 'CITY_NOT_FOUND', 'This city is not served.');
    }
    const marketId = city.marketId;
    await this.prisma.$transaction(async (tx) => {
      await lockCourierProfile(tx, userId);
      const existing = await tx.courierProfile.findUnique({ where: { userId } });
      if (existing && existing.status !== 'REJECTED' && !existing.employmentEndedAt) {
        throw new DomainError(
          'CONFLICT',
          'COURIER_APPLICATION_EXISTS',
          'You already have a courier application or profile.',
          [{ field: 'status', issue: existing.status }],
        );
      }
      const data = {
        cityId: input.cityId,
        marketId,
        vehicleType: input.vehicleType,
        status: 'APPLIED' as const,
        availability: 'OFFLINE' as const,
        statusReason: null,
        decidedBy: null,
        decidedAt: null,
        kind: 'PLATFORM' as const,
        employerMerchantId: null,
        allBranches: false,
        employmentEndedAt: null,
      };
      if (existing) {
        await tx.courierProfileStore.deleteMany({ where: { userId } });
        await tx.courierProfile.update({
          where: { userId },
          data: { ...data, version: { increment: 1 } },
        });
      } else {
        await tx.courierProfile.create({ data: { userId, ...data } });
      }
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'courier.applied',
          resourceType: 'courier',
          resourceId: userId,
          requestId: ctx.requestId ?? null,
          metadata: { cityId: input.cityId, vehicleType: input.vehicleType },
        },
        tx,
      );
    });
    return this.view(userId);
  }

  /** Where an application can be made (T-MOBILE-008): ids and names only. */
  applicationCities(): Promise<{ id: string; nameAr: string; nameEn: string }[]> {
    return this.cities.listServed();
  }

  async decide(
    courierId: string,
    decision: CourierDecision,
    reason: string,
    actor: Actor,
  ): Promise<CourierView> {
    const rule = DECISIONS[decision];
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'A reason is required.');
    }
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: CourierStatusValue; endedAt: Date | null }[]>`
        SELECT status, employment_ended_at AS "endedAt" FROM courier_profiles
         WHERE user_id = ${courierId}::uuid FOR UPDATE`;
      const current = rows[0];
      if (!current) throw notFound();
      // The merchant ended the employment: only a new nomination or application brings them back.
      if (decision === 'reinstate' && current.endedAt) {
        throw new DomainError(
          'CONFLICT',
          'COURIER_EMPLOYMENT_ENDED',
          'The employer ended this employment; the courier cannot be reinstated.',
        );
      }
      if (!rule.from.includes(current.status)) {
        throw new DomainError(
          'CONFLICT',
          'COURIER_STATE_CONFLICT',
          `The courier is ${current.status} and cannot be ${decision}d.`,
          [{ field: 'status', issue: current.status }],
        );
      }
      if (decision === 'suspend') await this.assertNoActiveDelivery(tx, courierId);
      await tx.courierProfile.update({
        where: { userId: courierId },
        data: {
          status: rule.to,
          availability: 'OFFLINE',
          availableSince: null,
          statusReason: trimmed,
          decidedBy: actor.principal.userId,
          decidedAt: new Date(),
          version: { increment: 1 },
        },
      });
      if (rule.to === 'APPROVED') {
        await this.roles.grantCourierRole(tx, courierId, actor.principal.userId);
      } else {
        await this.roles.revokeCourierRole(tx, courierId, {
          userId: actor.principal.userId,
          context: actor.ctx,
        });
      }
      // The applicant is told (T-NOTIFY-001); the reason stays in the audit log and the profile.
      await this.outbox.append(tx, {
        eventType: 'courier.decided',
        aggregateType: 'courier',
        aggregateId: courierId,
        payload: { courierId, decision },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: `courier.${decision}d`,
          resourceType: 'courier',
          resourceId: courierId,
          requestId: actor.ctx.requestId ?? null,
          metadata: { from: current.status, to: rule.to, reason: trimmed },
        },
        tx,
      );
    });
    // A courier who stops working never keeps an offer waiting for its TTL.
    if (decision !== 'approve' && decision !== 'reinstate') {
      await this.dispatch.withdrawOffersOf(courierId);
    }
    return this.view(courierId);
  }

  /** Only an APPROVED courier can go AVAILABLE (also a CHECK constraint). */
  async setAvailability(courierId: string, available: boolean): Promise<CourierView> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: CourierStatusValue }[]>`
        SELECT status FROM courier_profiles WHERE user_id = ${courierId}::uuid FOR UPDATE`;
      if (!rows[0]) throw notFound();
      if (available && rows[0].status !== 'APPROVED') {
        throw new DomainError(
          'FORBIDDEN',
          'COURIER_NOT_APPROVED',
          'Only approved couriers can go online.',
        );
      }
      await tx.courierProfile.update({
        where: { userId: courierId },
        data: available
          ? { availability: 'AVAILABLE', availableSince: new Date(), version: { increment: 1 } }
          : { availability: 'OFFLINE', availableSince: null, version: { increment: 1 } },
      });
    });
    if (!available) await this.dispatch.withdrawOffersOf(courierId);
    return this.view(courierId);
  }

  /**
   * Location intake (T-DELIVERY-002). Accepted from an AVAILABLE courier or one with an active
   * delivery. Every accepted point is kept as a ping (30-day retention, D-023); only plausible
   * ones update the latest position used for dispatch.
   */
  async reportLocation(
    courierId: string,
    fix: { lat: number; lng: number; recordedAt: Date },
  ): Promise<{ accepted: boolean; flag: string | null }> {
    const profile = await this.prisma.courierProfile.findUnique({
      where: { userId: courierId },
      include: { location: true },
    });
    if (!profile) throw notFound();
    const active = await this.hasActiveDelivery(this.prisma, courierId);
    if (profile.availability !== 'AVAILABLE' && !active) {
      throw new DomainError(
        'CONFLICT',
        'COURIER_NOT_ON_DUTY',
        'Location is only shared while online or delivering.',
      );
    }
    const now = new Date();
    const previous = profile.location
      ? {
          lat: profile.location.latitude,
          lng: profile.location.longitude,
          recordedAt: profile.location.recordedAt,
        }
      : null;
    const flag = classifyFix(fix, previous, now);
    if (flag === 'FUTURE') {
      throw new DomainError(
        'INVALID_INPUT',
        'INVALID_LOCATION_TIME',
        'The fix time is in the future.',
      );
    }
    const recordedAt = clampRecordedAt(fix.recordedAt, now);
    await this.prisma.$transaction(async (tx) => {
      await tx.courierLocationPing.create({
        data: { courierId, latitude: fix.lat, longitude: fix.lng, recordedAt, flag },
      });
      if (flag === null) {
        await tx.courierLocation.upsert({
          where: { courierId },
          create: { courierId, latitude: fix.lat, longitude: fix.lng, recordedAt },
          update: { latitude: fix.lat, longitude: fix.lng, recordedAt, receivedAt: now },
        });
      }
    });
    // After the commit and not awaited: telling the customer never delays or fails the report.
    if (flag === null && active) void this.tracking.publishPosition(courierId);
    return { accepted: flag === null, flag };
  }

  async list(filter: {
    status?: CourierStatusValue;
    cityId?: string;
    kind?: CourierKindValue;
  }): Promise<CourierView[]> {
    const rows = await this.prisma.courierProfile.findMany({
      where: {
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.cityId ? { cityId: filter.cityId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { userId: true },
    });
    return Promise.all(rows.map((r) => this.view(r.userId)));
  }

  async view(courierId: string, db: TransactionClient = this.prisma): Promise<CourierView> {
    const p = await db.courierProfile.findUnique({
      where: { userId: courierId },
      include: { location: true },
    });
    if (!p) throw notFound();
    const contact = await this.accounts.contact(courierId, db);
    const employerName = p.employerMerchantId
      ? ((await this.merchants.merchantNames([p.employerMerchantId], db)).get(
          p.employerMerchantId,
        ) ?? '')
      : null;
    return {
      userId: p.userId,
      displayName: contact?.displayName ?? '',
      phone: contact?.phone ?? null,
      cityId: p.cityId,
      status: p.status,
      availability: p.availability,
      vehicleType: p.vehicleType,
      statusReason: p.statusReason,
      decidedAt: p.decidedAt,
      location: p.location
        ? { lat: p.location.latitude, lng: p.location.longitude, recordedAt: p.location.recordedAt }
        : null,
      createdAt: p.createdAt,
      kind: p.kind,
      employerMerchantId: p.employerMerchantId,
      employerName,
      employmentEndedAt: p.employmentEndedAt,
    };
  }

  /**
   * T-DELIVERY-008 picker: couriers a searching delivery can be assigned to by hand, nearest first.
   * Same eligibility as the assignment itself (same market, approved, online, holding nothing,
   * and of the delivery's leg: platform couriers, or the branch's own merchant couriers); no radius and no location freshness rule, because staff may override the ranking, never
   * eligibility. The assignment re-checks everything under locks.
   */
  async assignableFor(deliveryId: string): Promise<AssignableCourierView[]> {
    const delivery = await this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: { leg: true, storeId: true },
    });
    if (!delivery) {
      throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
    }
    const { leg, storeId } = delivery;
    const merchantId = (await this.merchants.storeContext(storeId))?.merchantId ?? null;
    const rows = await this.prisma.$queryRaw<
      {
        courierId: string;
        vehicleType: VehicleTypeValue;
        distanceM: number | null;
        locationAt: Date | null;
        pendingOffer: boolean;
        kind: CourierKindValue;
        employerMerchantId: string | null;
      }[]
    >`
      SELECT cp.user_id AS "courierId", cp.vehicle_type::text AS "vehicleType",
             CASE WHEN cl.courier_id IS NULL THEN NULL ELSE
               round(extensions.ST_Distance(
                 extensions.ST_SetSRID(extensions.ST_MakePoint(d.pickup_lng, d.pickup_lat), 4326)::extensions.geography,
                 extensions.ST_SetSRID(extensions.ST_MakePoint(cl.longitude, cl.latitude), 4326)::extensions.geography))::int
             END AS "distanceM",
             cl.recorded_at AS "locationAt", cp.kind,
             cp.employer_merchant_id AS "employerMerchantId",
             EXISTS (SELECT 1 FROM delivery_offers o WHERE o.courier_id = cp.user_id
                      AND o.status = 'PENDING') AS "pendingOffer"
        FROM deliveries d
        JOIN courier_profiles cp ON cp.market_id = d.market_id
        LEFT JOIN courier_locations cl ON cl.courier_id = cp.user_id
       WHERE d.id = ${deliveryId}::uuid
         AND cp.status = 'APPROVED' AND cp.availability = 'AVAILABLE'
         AND ((${leg} = 'PLATFORM' AND cp.kind = 'PLATFORM')
              OR (${leg} = 'STORE' AND cp.kind = 'MERCHANT'
                  AND cp.employer_merchant_id = ${merchantId}::uuid
                  AND cp.employment_ended_at IS NULL
                  AND (cp.all_branches OR EXISTS (SELECT 1 FROM courier_profile_stores s
                        WHERE s.user_id = cp.user_id AND s.store_id = ${storeId}::uuid))))
         AND NOT EXISTS (SELECT 1 FROM delivery_assignments a WHERE a.courier_id = cp.user_id
                          AND a.status = 'ACTIVE')
       ORDER BY "distanceM" ASC NULLS LAST, cp.user_id
       LIMIT 50`;
    const employers = await this.merchants.merchantNames(
      rows.flatMap((r) => r.employerMerchantId ?? []),
    );
    return Promise.all(
      rows.map(async (r) => {
        const contact = await this.accounts.contact(r.courierId);
        return {
          ...r,
          distanceM: r.distanceM === null ? null : straightLineDistance(r.distanceM).meters,
          displayName: contact?.displayName ?? '',
          phone: contact?.phone ?? null,
          employerName: r.employerMerchantId ? (employers.get(r.employerMerchantId) ?? '') : null,
        };
      }),
    );
  }

  protected hasActiveDelivery(db: TransactionClient, courierId: string): Promise<boolean> {
    return this.deliveries.hasActiveDelivery(courierId, db);
  }

  protected async assertNoActiveDelivery(db: TransactionClient, courierId: string): Promise<void> {
    if (await this.hasActiveDelivery(db, courierId)) {
      throw new DomainError(
        'CONFLICT',
        'COURIER_HAS_ACTIVE_DELIVERY',
        "Reassign the courier's active delivery first.",
      );
    }
  }
}
