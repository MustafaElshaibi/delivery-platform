import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  normalizeEmail,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { cleanText, type MerchantStatusValue } from '../domain/merchant-rules.js';
import { merchantNotFound } from './membership-access.js';
import { MerchantApplicationService } from './merchant-application.service.js';
import {
  MembershipService,
  type MemberView,
  type PendingInvitationView,
} from './membership.service.js';
import { StoreService, type StoreView } from './store.service.js';

export interface MerchantSummary {
  id: string;
  name: string;
  nameAr: string | null;
  status: MerchantStatusValue;
  marketId: string;
  storeCount: number;
  createdAt: Date;
  /** The merchant was added by its owner through "Add your store". */
  fromApplication: boolean;
}

export interface MerchantDetail extends MerchantSummary {
  contactEmail: string | null;
  contactPhone: string | null;
  statusReason: string | null;
  stores: StoreView[];
  members: MemberView[];
  pendingInvitations: PendingInvitationView[];
}

export interface CreateMerchantInput {
  name: string;
  nameAr?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  marketId: string;
}

/** Onboarding transitions (D-022). REJECTED is terminal. */
const ALLOWED: Record<MerchantStatusValue, MerchantStatusValue[]> = {
  PENDING_REVIEW: ['ACTIVE', 'REJECTED'],
  ACTIVE: ['SUSPENDED'],
  SUSPENDED: ['ACTIVE'],
  REJECTED: [],
};

@Injectable()
export class MerchantAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly stores: StoreService,
    private readonly memberships: MembershipService,
    private readonly audit: AuditLogService,
    private readonly applications: MerchantApplicationService,
  ) {}

  async list(status?: MerchantStatusValue): Promise<MerchantSummary[]> {
    const rows = await this.prisma.merchant.findMany({
      where: status ? { status } : {},
      include: { _count: { select: { stores: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const applied = await this.applications.fromApplications(rows.map((m) => m.id));
    return rows.map((m) => ({
      id: m.id,
      name: m.name,
      nameAr: m.nameAr,
      status: m.status,
      marketId: m.marketId,
      storeCount: m._count.stores,
      createdAt: m.createdAt,
      fromApplication: applied.has(m.id),
    }));
  }

  async get(merchantId: string): Promise<MerchantDetail> {
    const m = await this.prisma.merchant.findUnique({
      where: { id: merchantId },
      include: { _count: { select: { stores: true } } },
    });
    if (!m) throw merchantNotFound();
    const applied = await this.applications.fromApplications([merchantId]);
    const [stores, members, pendingInvitations] = await Promise.all([
      this.stores.listForMerchant(merchantId),
      this.memberships.members(merchantId),
      this.memberships.pendingInvitations(merchantId),
    ]);
    return {
      id: m.id,
      name: m.name,
      nameAr: m.nameAr,
      status: m.status,
      marketId: m.marketId,
      storeCount: m._count.stores,
      createdAt: m.createdAt,
      fromApplication: applied.has(m.id),
      contactEmail: m.contactEmail,
      contactPhone: m.contactPhone,
      statusReason: m.statusReason,
      stores,
      members,
      pendingInvitations,
    };
  }

  async create(input: CreateMerchantInput, actor: { principal: Principal; ctx: RequestContext }) {
    const name = cleanText(input.name, 'name', 1, 150);
    const nameAr = input.nameAr ? cleanText(input.nameAr, 'nameAr', 1, 150) : null;
    const contactEmail = input.contactEmail ? normalizeEmail(input.contactEmail) : null;
    const contactPhone = input.contactPhone?.trim() || null;
    const merchant = await this.prisma.$transaction(async (tx) => {
      const market = await this.markets.get(input.marketId, tx);
      if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
      const created = await tx.merchant.create({
        data: {
          name,
          nameAr,
          contactEmail,
          contactPhone,
          marketId: market.id,
          createdById: actor.principal.userId,
        },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'merchant.created',
          resourceType: 'merchant',
          resourceId: created.id,
          requestId: actor.ctx.requestId ?? null,
          metadata: { marketId: market.id },
        },
        tx,
      );
      return created;
    });
    return this.get(merchant.id);
  }

  async setStatus(
    merchantId: string,
    status: MerchantStatusValue,
    reason: string,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<MerchantDetail> {
    const why = cleanText(reason, 'reason', 3, 500);
    const from = (Object.keys(ALLOWED) as MerchantStatusValue[]).filter((s) =>
      ALLOWED[s].includes(status),
    );
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.merchant.updateMany({
        where: { id: merchantId, status: { in: from } },
        data: { status, statusReason: why },
      });
      if (updated.count === 0) {
        const current = await tx.merchant.findUnique({
          where: { id: merchantId },
          select: { status: true },
        });
        if (!current) throw merchantNotFound();
        throw new DomainError(
          'CONFLICT',
          'MERCHANT_STATE_CONFLICT',
          `A ${current.status} merchant cannot become ${status}.`,
        );
      }
      await this.applications.recordDecision(tx, merchantId, status, why, actor);
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'merchant.status_changed',
          resourceType: 'merchant',
          resourceId: merchantId,
          requestId: actor.ctx.requestId ?? null,
          metadata: { status, reason: why },
        },
        tx,
      );
    });
    return this.get(merchantId);
  }
}
