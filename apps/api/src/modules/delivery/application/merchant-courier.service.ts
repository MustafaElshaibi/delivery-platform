import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { AppEnv } from '../../../config/env.js';
import { APP_ENV } from '../../../config/config.module.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import {
  AccountQueries,
  CourierAccountCommands,
  maskPhone,
  normalizePhone,
} from '../../identity/identity.public.js';
import {
  MembershipAccess,
  type MemberPrincipal,
  MerchantQueries,
  type MemberContext,
} from '../../merchants/merchants.public.js';
import {
  assertScopeShape,
  type BranchScope,
  effectiveNominationStatus,
  type NominationStatusValue,
  withinMemberScope,
} from '../domain/merchant-courier.js';
import type { Actor, CourierStatusValue, VehicleTypeValue } from './courier.service.js';
import { lockCourierProfile } from './courier-profile-lock.js';
import { DeliveryService } from './delivery.service.js';
import { DispatchService } from './dispatch.service.js';

export interface NominationView {
  id: string;
  status: NominationStatusValue;
  /** Masked until the person accepts. */
  phone: string;
  /** Set once accepted. */
  courierId: string | null;
  displayName: string | null;
  allBranches: boolean;
  storeIds: string[];
  vehicleType: VehicleTypeValue;
  expiresAt: Date;
  createdAt: Date;
  respondedAt: Date | null;
}

export interface MyNominationView {
  id: string;
  merchantId: string;
  merchantName: string;
  allBranches: boolean;
  branches: { id: string; name: string }[];
  vehicleType: VehicleTypeValue;
  expiresAt: Date;
  createdAt: Date;
}

export interface MerchantCourierView {
  courierId: string;
  displayName: string;
  phone: string | null;
  vehicleType: VehicleTypeValue;
  status: CourierStatusValue;
  availability: 'OFFLINE' | 'AVAILABLE';
  allBranches: boolean;
  storeIds: string[];
  holdsDelivery: boolean;
  employmentEndedAt: Date | null;
}

interface NominationRow {
  id: string;
  merchantId: string;
  phone: string;
  allBranches: boolean;
  storeIds: string[];
  vehicleType: VehicleTypeValue;
  status: NominationStatusValue;
  expiresAt: Date;
  acceptedBy: string | null;
  respondedAt: Date | null;
  createdAt: Date;
}

const nominationNotFound = () =>
  new DomainError('NOT_FOUND', 'NOMINATION_NOT_FOUND', 'This nomination does not exist.');
const courierNotFound = () =>
  new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.');
const closed = (status: NominationStatusValue) =>
  status === 'EXPIRED'
    ? new DomainError('CONFLICT', 'NOMINATION_EXPIRED', 'This nomination has expired.')
    : new DomainError(
        'CONFLICT',
        'NOMINATION_STATE_CONFLICT',
        'This nomination is no longer open.',
        [{ field: 'status', issue: status }],
      );

/**
 * A merchant's own couriers (T-DELIVERY-011; D-014, D-022). The merchant names a phone number and
 * learns nothing about whether an account uses it; the person with that verified phone accepts or
 * declines; Operations then decides the courier profile as for any courier. The merchant may end
 * the employment at any time the courier holds no delivery. Audit metadata never holds phones.
 */
@Injectable()
export class MerchantCourierService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly access: MembershipAccess,
    private readonly merchants: MerchantQueries,
    private readonly accounts: AccountQueries,
    private readonly roles: CourierAccountCommands,
    private readonly policies: PolicyResolver,
    private readonly deliveries: DeliveryService,
    private readonly dispatch: DispatchService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ── Merchant ──────────────────────────────────────────────────────────────

  async nominate(
    merchantId: string,
    input: {
      phone: string;
      phoneCountry?: string;
      allBranches: boolean;
      storeIds: string[];
      vehicleType: VehicleTypeValue;
    },
    actor: Actor,
  ): Promise<NominationView> {
    const member = await this.member(actor.principal, merchantId, true);
    const scope = { allBranches: input.allBranches, storeIds: [...new Set(input.storeIds)] };
    assertScopeShape(scope);
    await this.assertOwnBranches(member, merchantId, scope);
    const phone = normalizePhone(input.phone, this.env.DEFAULT_PHONE_REGION, input.phoneCountry);
    const { validityDays } = await this.policies.require('merchant.courier_nomination', {});

    const id = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`courier-nomination:${merchantId}:${phone}`}))`;
      const now = new Date();
      await tx.merchantCourierNomination.updateMany({
        where: { merchantId, phone, status: 'PENDING', expiresAt: { lte: now } },
        data: { status: 'EXPIRED', respondedAt: now },
      });
      if (
        await tx.merchantCourierNomination.findFirst({
          where: { merchantId, phone, status: 'PENDING' },
          select: { id: true },
        })
      ) {
        throw new DomainError(
          'CONFLICT',
          'NOMINATION_EXISTS',
          'A nomination for this number is already waiting.',
        );
      }
      const created = await tx.merchantCourierNomination.create({
        data: {
          merchantId,
          phone,
          allBranches: scope.allBranches,
          storeIds: scope.storeIds,
          vehicleType: input.vehicleType,
          expiresAt: new Date(now.getTime() + validityDays * 86_400_000),
          nominatedBy: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'courier.nominated', 'courier_nomination', created.id, {
        merchantId,
        allBranches: scope.allBranches,
        storeIds: scope.storeIds,
        vehicleType: input.vehicleType,
      });
      return created.id;
    });
    const row = await this.prisma.merchantCourierNomination.findUniqueOrThrow({ where: { id } });
    return this.nominationView(row);
  }

  async nominations(who: MemberPrincipal, merchantId: string): Promise<NominationView[]> {
    const member = await this.member(who, merchantId, false);
    const rows = await this.prisma.merchantCourierNomination.findMany({
      where: { merchantId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return Promise.all(
      rows.filter((r) => withinMemberScope(member, r)).map((r) => this.nominationView(r)),
    );
  }

  async revoke(merchantId: string, nominationId: string, actor: Actor): Promise<NominationView> {
    const member = await this.member(actor.principal, merchantId, true);
    await this.prisma.$transaction(async (tx) => {
      const n = await this.lockNomination(tx, nominationId);
      if (!n || n.merchantId !== merchantId || !withinMemberScope(member, n)) {
        throw nominationNotFound();
      }
      const status = effectiveNominationStatus(n, new Date());
      if (status !== 'PENDING') throw closed(status);
      await tx.merchantCourierNomination.update({
        where: { id: n.id },
        data: { status: 'REVOKED', respondedAt: new Date() },
      });
      await this.record(tx, actor, 'courier.nomination_revoked', 'courier_nomination', n.id, {
        merchantId,
      });
    });
    const row = await this.prisma.merchantCourierNomination.findUniqueOrThrow({
      where: { id: nominationId },
    });
    return this.nominationView(row);
  }

  async couriers(who: MemberPrincipal, merchantId: string): Promise<MerchantCourierView[]> {
    const member = await this.member(who, merchantId, false);
    const profiles = await this.prisma.courierProfile.findMany({
      where: { employerMerchantId: merchantId },
      include: { stores: { select: { storeId: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const visible = profiles.filter((p) => withinMemberScope(member, scopeOf(p)));
    const busy = await this.holding(visible.map((p) => p.userId));
    return Promise.all(visible.map((p) => this.courierView(p, busy.has(p.userId))));
  }

  /** Ends the employment: suspended for good, offline, offers withdrawn, COURIER role revoked. */
  async end(
    merchantId: string,
    courierId: string,
    reason: string,
    actor: Actor,
  ): Promise<MerchantCourierView> {
    const member = await this.member(actor.principal, merchantId, true);
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'A reason is required.');
    }
    await this.prisma.$transaction(async (tx) => {
      await lockCourierProfile(tx, courierId);
      const p = await tx.courierProfile.findUnique({
        where: { userId: courierId },
        include: { stores: { select: { storeId: true } } },
      });
      if (!p || p.employerMerchantId !== merchantId || !withinMemberScope(member, scopeOf(p))) {
        throw courierNotFound();
      }
      if (p.employmentEndedAt) {
        throw new DomainError(
          'CONFLICT',
          'COURIER_EMPLOYMENT_ENDED',
          'This employment has already ended.',
        );
      }
      if (p.status === 'REJECTED') {
        throw new DomainError(
          'CONFLICT',
          'COURIER_STATE_CONFLICT',
          'The application was rejected; there is no employment to end.',
          [{ field: 'status', issue: p.status }],
        );
      }
      if (await this.deliveries.hasActiveDelivery(courierId, tx)) {
        throw new DomainError(
          'CONFLICT',
          'COURIER_HAS_ACTIVE_DELIVERY',
          "Reassign the courier's active delivery first.",
        );
      }
      const now = new Date();
      await tx.courierProfile.update({
        where: { userId: courierId },
        data: {
          status: 'SUSPENDED',
          availability: 'OFFLINE',
          availableSince: null,
          employmentEndedAt: now,
          statusReason: trimmed,
          decidedBy: actor.principal.userId,
          decidedAt: now,
          version: { increment: 1 },
        },
      });
      await this.roles.revokeCourierRole(tx, courierId, {
        userId: actor.principal.userId,
        context: actor.ctx,
      });
      await this.record(tx, actor, 'courier.employment_ended', 'courier', courierId, {
        merchantId,
        from: p.status,
        reason: trimmed,
      });
    });
    await this.dispatch.withdrawOffersOf(courierId);
    const after = await this.prisma.courierProfile.findUniqueOrThrow({
      where: { userId: courierId },
      include: { stores: { select: { storeId: true } } },
    });
    return this.courierView(after, false);
  }

  // ── The nominated person ──────────────────────────────────────────────────

  async mine(userId: string): Promise<MyNominationView[]> {
    const phone = await this.verifiedPhone(userId);
    const rows = await this.prisma.merchantCourierNomination.findMany({
      where: { phone, status: 'PENDING', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return Promise.all(
      rows.map(async (n) => {
        const [merchant, branches] = await Promise.all([
          this.merchants.merchantSummary(n.merchantId),
          this.merchants.branches(n.merchantId),
        ]);
        return {
          id: n.id,
          merchantId: n.merchantId,
          merchantName: merchant?.name ?? '',
          allBranches: n.allBranches,
          branches: branches
            .filter((b) => n.allBranches || n.storeIds.includes(b.id))
            .map((b) => ({ id: b.id, name: b.name })),
          vehicleType: n.vehicleType,
          expiresAt: n.expiresAt,
          createdAt: n.createdAt,
        };
      }),
    );
  }

  /**
   * Single winner: the person's courier profile and the nomination are locked, so two accepts (of
   * one nomination, or of two merchants') cannot both create a profile.
   */
  async accept(userId: string, nominationId: string, actor: Actor): Promise<void> {
    const phone = await this.verifiedPhone(userId);
    await this.prisma.$transaction(async (tx) => {
      await lockCourierProfile(tx, userId);
      const n = await this.lockNomination(tx, nominationId);
      if (!n || n.phone !== phone) throw nominationNotFound();
      const status = effectiveNominationStatus(n, new Date());
      if (status !== 'PENDING') throw closed(status);
      const merchant = await this.merchants.merchantSummary(n.merchantId, tx);
      if (merchant?.status !== 'ACTIVE') {
        throw new DomainError(
          'CONFLICT',
          'MERCHANT_NOT_ACTIVE',
          'This merchant cannot take couriers now.',
        );
      }
      const branches = (await this.merchants.branches(n.merchantId, tx)).filter(
        (b) => n.allBranches || n.storeIds.includes(b.id),
      );
      const home = branches[0];
      if (!home) {
        throw new DomainError(
          'CONFLICT',
          'NOMINATION_STATE_CONFLICT',
          'This merchant has no branch.',
        );
      }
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
        cityId: home.cityId,
        marketId: merchant.marketId,
        vehicleType: n.vehicleType,
        status: 'APPLIED' as const,
        availability: 'OFFLINE' as const,
        availableSince: null,
        statusReason: null,
        decidedBy: null,
        decidedAt: null,
        kind: 'MERCHANT' as const,
        employerMerchantId: n.merchantId,
        allBranches: n.allBranches,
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
      if (!n.allBranches) {
        await tx.courierProfileStore.createMany({
          data: n.storeIds.map((storeId) => ({ userId, storeId })),
        });
      }
      await tx.merchantCourierNomination.update({
        where: { id: n.id },
        data: { status: 'ACCEPTED', acceptedBy: userId, respondedAt: new Date() },
      });
      await this.record(tx, actor, 'courier.nomination_accepted', 'courier_nomination', n.id, {
        merchantId: n.merchantId,
      });
    });
  }

  async decline(userId: string, nominationId: string, actor: Actor): Promise<void> {
    const phone = await this.verifiedPhone(userId);
    await this.prisma.$transaction(async (tx) => {
      const n = await this.lockNomination(tx, nominationId);
      if (!n || n.phone !== phone) throw nominationNotFound();
      const status = effectiveNominationStatus(n, new Date());
      if (status !== 'PENDING') throw closed(status);
      await tx.merchantCourierNomination.update({
        where: { id: n.id },
        data: { status: 'DECLINED', respondedAt: new Date() },
      });
      await this.record(tx, actor, 'courier.nomination_declined', 'courier_nomination', n.id, {
        merchantId: n.merchantId,
      });
    });
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private member(who: MemberPrincipal, merchantId: string, write: boolean): Promise<MemberContext> {
    return this.access.forMerchant(who, merchantId, 'couriers.manage', { write });
  }

  /** Every named branch is the merchant's and within the member's own branches. */
  private async assertOwnBranches(
    member: MemberContext,
    merchantId: string,
    scope: BranchScope,
  ): Promise<void> {
    if (scope.allBranches) {
      if (!member.allBranches) {
        throw new DomainError(
          'FORBIDDEN',
          'FORBIDDEN',
          'Only a member of every branch can nominate a courier for all branches.',
        );
      }
      if ((await this.merchants.branches(merchantId)).length === 0) {
        throw new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'Store not found.');
      }
      return;
    }
    const own = new Set((await this.merchants.branches(merchantId)).map((b) => b.id));
    if (!scope.storeIds.every((id) => own.has(id)) || !withinMemberScope(member, scope)) {
      throw new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'Store not found.');
    }
  }

  private async verifiedPhone(userId: string): Promise<string> {
    const contact = await this.accounts.contact(userId);
    if (!contact?.phone || !contact.phoneVerified) {
      throw new DomainError('FORBIDDEN', 'PHONE_NOT_VERIFIED', 'Verify your phone number first.');
    }
    return contact.phone;
  }

  private async lockNomination(tx: TransactionClient, id: string): Promise<NominationRow | null> {
    await tx.$queryRaw`SELECT id FROM merchant_courier_nominations WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.merchantCourierNomination.findUnique({ where: { id } });
  }

  private async nominationView(n: NominationRow): Promise<NominationView> {
    const status = effectiveNominationStatus(n, new Date());
    const accepted = status === 'ACCEPTED' && n.acceptedBy;
    const contact = accepted ? await this.accounts.contact(n.acceptedBy!) : null;
    return {
      id: n.id,
      status,
      phone: accepted ? n.phone : maskPhone(n.phone),
      courierId: accepted ? n.acceptedBy : null,
      displayName: contact?.displayName ?? null,
      allBranches: n.allBranches,
      storeIds: n.storeIds,
      vehicleType: n.vehicleType,
      expiresAt: n.expiresAt,
      createdAt: n.createdAt,
      respondedAt: n.respondedAt,
    };
  }

  /** Which of these couriers hold a delivery now. */
  private async holding(courierIds: string[]): Promise<Set<string>> {
    const rows = await this.prisma.deliveryAssignment.findMany({
      where: { courierId: { in: courierIds }, status: 'ACTIVE' },
      select: { courierId: true },
    });
    return new Set(rows.map((r) => r.courierId));
  }

  private async courierView(
    p: {
      userId: string;
      vehicleType: VehicleTypeValue;
      status: CourierStatusValue;
      availability: 'OFFLINE' | 'AVAILABLE';
      allBranches: boolean;
      employmentEndedAt: Date | null;
      stores: { storeId: string }[];
    },
    holdsDelivery: boolean,
  ): Promise<MerchantCourierView> {
    const contact = await this.accounts.contact(p.userId);
    return {
      courierId: p.userId,
      displayName: contact?.displayName ?? '',
      phone: contact?.phone ?? null,
      vehicleType: p.vehicleType,
      status: p.status,
      availability: p.availability,
      allBranches: p.allBranches,
      storeIds: p.stores.map((s) => s.storeId),
      holdsDelivery,
      employmentEndedAt: p.employmentEndedAt,
    };
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    resourceType: string,
    resourceId: string,
    metadata: Record<string, string | boolean | string[]>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType,
        resourceId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

const scopeOf = (p: { allBranches: boolean; stores: { storeId: string }[] }): BranchScope => ({
  allBranches: p.allBranches,
  storeIds: p.stores.map((s) => s.storeId),
});
