import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import {
  AccountQueries,
  MerchantAccountCommands,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import {
  APPLICATION_BRANCH_DEFAULTS,
  APPLICATION_LIMIT,
  APPLICATION_WINDOW_DAYS,
  type ApplicationOutcome,
  applicationState,
  type ApplicationState,
  requiredDocumentStates,
  type RequiredDocumentState,
} from '../domain/merchant-application.js';
import { cleanText, type MerchantStatusValue } from '../domain/merchant-rules.js';
import type { MerchantDocumentTypeValue, StoreTypeSummary } from '../domain/store-types.js';
import { MERCHANT_APPLICATION_DECIDED_EVENT } from './merchant-application.events.js';
import { StoreService } from './store.service.js';
import { StoreTypeQueries, typeNotAvailable } from './store-types.queries.js';

export interface ApplicationInput {
  marketId: string;
  cityId: string;
  storeType: string;
  name: string;
  nameAr?: string | null;
  addressText: string;
  location: { lat: number; lng: number };
  phone?: string | null;
  note?: string | null;
}

export interface ApplicationOptions {
  markets: {
    marketId: string;
    cities: { id: string; nameAr: string; nameEn: string }[];
    storeTypes: StoreTypeSummary[];
  }[];
}

/** What a person is told about an application of their own. */
export interface OwnApplicationView {
  id: string;
  merchantId: string;
  state: ApplicationState;
  name: string;
  nameAr: string | null;
  storeType: StoreTypeSummary;
  cityId: string;
  cityNameAr: string;
  cityNameEn: string;
  submittedAt: string;
  decidedAt: string | null;
  /** Only when rejected or closed. */
  reason: string | null;
  /** The documents this kind of store needs and where each stands. */
  documents: { type: MerchantDocumentTypeValue; status: RequiredDocumentState }[];
  /** The merchant console, when the platform has an address configured. */
  consoleUrl: string | null;
  /**
   * The console signs in with email and password (D-002). Null: the account has no email yet
   * and must add one first.
   */
  signInEmail: string | null;
  /** Another application would be accepted now. */
  mayApplyAgain: boolean;
}

export interface StaffApplicationSummary {
  id: string;
  merchantId: string;
  state: ApplicationState;
  name: string;
  nameAr: string | null;
  storeType: StoreTypeSummary;
  marketId: string;
  cityId: string;
  cityNameAr: string;
  cityNameEn: string;
  applicantName: string;
  applicantPhone: string | null;
  submittedAt: Date;
  decidedAt: Date | null;
}

export interface StaffApplicationDetail extends StaffApplicationSummary {
  storeId: string;
  addressText: string;
  location: { lat: number; lng: number };
  phone: string | null;
  note: string | null;
  decisionReason: string | null;
  decidedByName: string | null;
  documents: { type: MerchantDocumentTypeValue; status: RequiredDocumentState }[];
}

export interface ApplicationFilter {
  state?: ApplicationState;
  marketId?: string;
  cityId?: string;
  storeType?: string;
}

interface Row {
  id: string;
  merchantId: string;
  storeId: string;
  applicantId: string;
  marketId: string;
  cityId: string;
  storeType: string;
  name: string;
  nameAr: string | null;
  addressText: string;
  latitude: number;
  longitude: number;
  phone: string | null;
  note: string | null;
  createdAt: Date;
  outcome: ApplicationOutcome | null;
  decidedById: string | null;
  decisionReason: string | null;
  decidedAt: Date | null;
}

export const applicationNotFound = () =>
  new DomainError('NOT_FOUND', 'MERCHANT_APPLICATION_NOT_FOUND', 'Application not found.');

const exists = () =>
  new DomainError(
    'CONFLICT',
    'MERCHANT_APPLICATION_EXISTS',
    'You already have an application waiting for review.',
  );

const OPERATION = 'POST /api/v1/me/merchant-application';
const windowStart = () => new Date(Date.now() - APPLICATION_WINDOW_DAYS * 24 * 3600_000);

/**
 * "Add your store" (T-MERCHANT-009, D-070, ADR-0049): one transaction creates the merchant
 * (PENDING_REVIEW), its first branch (paused, serving nowhere), the applicant's OWNER membership
 * and the application row. Staff decide through the merchant status change.
 */
@Injectable()
export class MerchantApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly types: StoreTypeQueries,
    private readonly stores: StoreService,
    private readonly accounts: AccountQueries,
    private readonly roles: MerchantAccountCommands,
    private readonly audit: AuditLogService,
    private readonly outbox: OutboxWriter,
    private readonly idempotency: IdempotencyService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Markets, cities and kinds that can be named: only pairs the server would accept. */
  async options(): Promise<ApplicationOptions> {
    const [cities, types] = await Promise.all([
      this.cities.listServedWithMarket(),
      this.types.openForApplications(),
    ]);
    const marketIds = [...new Set(cities.map((c) => c.marketId))];
    return {
      markets: marketIds.flatMap((marketId) => {
        const storeTypes = types
          .filter((t) => t.marketId === marketId)
          .map(({ code, name, nameAr, icon }) => ({ code, name, nameAr, icon }));
        if (storeTypes.length === 0) return [];
        return [
          {
            marketId,
            cities: cities
              .filter((c) => c.marketId === marketId)
              .map(({ id, nameAr, nameEn }) => ({ id, nameAr, nameEn })),
            storeTypes,
          },
        ];
      }),
    };
  }

  /** Idempotent by key: a retried request returns the first answer and creates nothing more. */
  async apply(
    principal: Principal,
    input: ApplicationInput,
    key: string,
    ctx: RequestContext,
  ): Promise<OwnApplicationView> {
    const userId = principal.userId;
    const contact = await this.accounts.contact(userId);
    if (!contact?.phoneVerified) {
      throw new DomainError(
        'FORBIDDEN',
        'PHONE_NOT_VERIFIED',
        'Verify your phone number before applying.',
      );
    }
    const result = await this.idempotency.execute<OwnApplicationView>(
      { scope: `user:${userId}`, operation: OPERATION, key, requestHash: hashRequest(input) },
      async (tx) => ({
        status: 201,
        body: await this.create(tx, principal, input, ctx),
      }),
    );
    return result.body;
  }

  private async create(
    tx: TransactionClient,
    principal: Principal,
    input: ApplicationInput,
    ctx: RequestContext,
  ): Promise<OwnApplicationView> {
    const userId = principal.userId;
    // Serialises this account's applications and memberships (the same key as invitations).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`merchant-membership:${userId}`}))`;
    if (await tx.merchantApplication.count({ where: { applicantId: userId, decidedAt: null } })) {
      throw exists();
    }
    if ((await this.recentCount(userId, tx)) >= APPLICATION_LIMIT) {
      throw new DomainError(
        'RULE_VIOLATION',
        'MERCHANT_APPLICATION_LIMIT',
        `At most ${APPLICATION_LIMIT} applications in ${APPLICATION_WINDOW_DAYS} days. Try again later.`,
      );
    }
    const name = cleanText(input.name, 'name', 1, 150);
    const nameAr = input.nameAr?.trim() ? cleanText(input.nameAr, 'nameAr', 1, 150) : null;
    const addressText = cleanText(input.addressText, 'addressText', 5, 500);
    const phone = input.phone?.trim() || null;
    const note = input.note?.trim() ? cleanText(input.note, 'note', 1, 500) : null;

    const market = await this.markets.get(input.marketId, tx);
    const city = await this.cities.get(input.cityId, tx);
    if (!market?.active || !city?.active || city.marketId !== market.id) {
      throw new DomainError('NOT_FOUND', 'CITY_NOT_FOUND', 'This city is not served.');
    }
    const type = await this.types.offered(input.storeType, market.id, tx);
    if (!type || type.regulated) throw typeNotAvailable(input.storeType);

    const merchant = await tx.merchant.create({
      data: {
        name,
        nameAr,
        contactPhone: phone,
        marketId: market.id,
        createdById: userId,
      },
      select: { id: true },
    });
    const storeId = await this.stores.createIn(
      tx,
      merchant.id,
      {
        name,
        nameAr,
        kind: type.code,
        cityId: city.id,
        addressText,
        location: input.location,
        phone,
        ...APPLICATION_BRANCH_DEFAULTS,
      },
      { principal, ctx },
    );
    await tx.merchantMember.create({
      data: { merchantId: merchant.id, userId, role: 'OWNER', allBranches: true },
    });
    await this.roles.grantMerchantRole(tx, userId);
    const row = await tx.merchantApplication.create({
      data: {
        merchantId: merchant.id,
        storeId,
        applicantId: userId,
        marketId: market.id,
        cityId: city.id,
        storeType: type.code,
        name,
        nameAr,
        addressText,
        latitude: input.location.lat,
        longitude: input.location.lng,
        phone,
        note,
      },
    });
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: userId,
        action: 'merchant.application_submitted',
        resourceType: 'merchant',
        resourceId: merchant.id,
        requestId: ctx.requestId ?? null,
        metadata: { applicationId: row.id, storeType: type.code, cityId: city.id },
      },
      tx,
    );
    return this.ownView(row, tx);
  }

  /** The account's latest application. 404 when it never applied. */
  async mine(userId: string): Promise<OwnApplicationView> {
    const row = await this.prisma.merchantApplication.findFirst({
      where: { applicantId: userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (!row) throw applicationNotFound();
    return this.ownView(row);
  }

  /** The console's home: the caller's applications that still have something to show. */
  async mineOpen(userId: string): Promise<OwnApplicationView[]> {
    const rows = await this.prisma.merchantApplication.findMany({
      where: { applicantId: userId, OR: [{ outcome: null }, { outcome: { not: 'APPROVED' } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: APPLICATION_LIMIT,
    });
    return Promise.all(rows.map((r) => this.ownView(r)));
  }

  /**
   * Called inside the merchant status change. Records the decision of an undecided application;
   * a merchant without one (created by staff, or already decided) is left as it is.
   */
  async recordDecision(
    tx: TransactionClient,
    merchantId: string,
    status: MerchantStatusValue,
    reason: string,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<void> {
    if (status !== 'ACTIVE' && status !== 'REJECTED') return;
    const row = await tx.merchantApplication.findUnique({ where: { merchantId } });
    if (!row || row.decidedAt) return;
    if (row.applicantId === actor.principal.userId) {
      throw new DomainError(
        'FORBIDDEN',
        'MERCHANT_APPLICATION_SELF_DECISION',
        'You cannot decide your own application.',
      );
    }
    // A suspended account is not approved, even before the worker closed its application.
    if (
      status === 'ACTIVE' &&
      !(await this.accounts.mayUseApp(row.applicantId, 'MERCHANT_WEB', tx))
    ) {
      throw new DomainError(
        'CONFLICT',
        'MERCHANT_APPLICANT_UNAVAILABLE',
        "The applicant's account cannot be used, so the store cannot be approved.",
      );
    }
    const outcome = status === 'ACTIVE' ? ('APPROVED' as const) : ('REJECTED' as const);
    await tx.merchantApplication.update({
      where: { id: row.id },
      data: {
        outcome,
        decidedById: actor.principal.userId,
        decisionReason: reason,
        decidedAt: new Date(),
      },
    });
    // No reason in the event: it reaches notification channels.
    await this.outbox.append(tx, {
      eventType: MERCHANT_APPLICATION_DECIDED_EVENT,
      aggregateType: 'merchant_application',
      aggregateId: row.id,
      payload: {
        applicationId: row.id,
        applicantId: row.applicantId,
        merchantId,
        decision: outcome,
      },
    });
  }

  /** Which of these merchants came from an application (staff lists mark them). */
  async fromApplications(merchantIds: readonly string[]): Promise<Set<string>> {
    const rows = await this.prisma.merchantApplication.findMany({
      where: { merchantId: { in: [...merchantIds] } },
      select: { merchantId: true },
    });
    return new Set(rows.map((r) => r.merchantId));
  }

  async listForStaff(filter: ApplicationFilter): Promise<StaffApplicationSummary[]> {
    const rows = await this.prisma.merchantApplication.findMany({
      where: {
        ...(filter.state
          ? { outcome: filter.state === 'PENDING_REVIEW' ? null : filter.state }
          : {}),
        ...(filter.marketId ? { marketId: filter.marketId } : {}),
        ...(filter.cityId ? { cityId: filter.cityId } : {}),
        ...(filter.storeType ? { storeType: filter.storeType } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    return this.summaries(rows);
  }

  async getForStaff(applicationId: string): Promise<StaffApplicationDetail> {
    const row = await this.prisma.merchantApplication.findUnique({
      where: { id: applicationId },
    });
    if (!row) throw applicationNotFound();
    const [summary] = await this.summaries([row]);
    const [decider, type] = await Promise.all([
      row.decidedById ? this.accounts.contact(row.decidedById) : null,
      this.types.byCode(row.storeType),
    ]);
    return {
      ...summary!,
      storeId: row.storeId,
      addressText: row.addressText,
      location: { lat: row.latitude, lng: row.longitude },
      phone: row.phone,
      note: row.note,
      decisionReason: row.decisionReason,
      decidedByName: decider?.displayName ?? null,
      documents: await this.documentStates(row.merchantId, type?.requiredDocuments ?? []),
    };
  }

  private async summaries(rows: Row[]): Promise<StaffApplicationSummary[]> {
    const [people, types, cities] = await Promise.all([
      this.accounts.people(rows.map((r) => r.applicantId)),
      this.types.byCodes(rows.map((r) => r.storeType)),
      this.cities.list(),
    ]);
    const cityOf = new Map(cities.map((c) => [c.id, c]));
    return rows.map((r) => {
      const type = types.get(r.storeType)!;
      return {
        id: r.id,
        merchantId: r.merchantId,
        state: applicationState(r.outcome),
        name: r.name,
        nameAr: r.nameAr,
        storeType: { code: type.code, name: type.name, nameAr: type.nameAr, icon: type.icon },
        marketId: r.marketId,
        cityId: r.cityId,
        cityNameAr: cityOf.get(r.cityId)?.nameAr ?? '',
        cityNameEn: cityOf.get(r.cityId)?.nameEn ?? '',
        applicantName: people.get(r.applicantId)?.displayName ?? '',
        applicantPhone: people.get(r.applicantId)?.phone ?? null,
        submittedAt: r.createdAt,
        decidedAt: r.decidedAt,
      };
    });
  }

  private async documentStates(
    merchantId: string,
    required: MerchantDocumentTypeValue[],
    db: TransactionClient = this.prisma,
  ) {
    const uploaded = required.length
      ? await db.merchantDocument.findMany({
          where: { merchantId, type: { in: required } },
          select: { type: true, status: true },
        })
      : [];
    return requiredDocumentStates(required, uploaded);
  }

  private recentCount(userId: string, db: TransactionClient): Promise<number> {
    return db.merchantApplication.count({
      where: { applicantId: userId, createdAt: { gt: windowStart() } },
    });
  }

  private async ownView(
    row: Row,
    db: TransactionClient = this.prisma,
  ): Promise<OwnApplicationView> {
    const type = (await this.types.byCode(row.storeType, db))!;
    // Everything here reads through `db`: inside a transaction a second connection could be
    // unavailable while other requests wait on this one's lock.
    const city = (await this.cities.list(db)).find((c) => c.id === row.cityId);
    const undecided = await db.merchantApplication.count({
      where: { applicantId: row.applicantId, decidedAt: null },
    });
    return {
      id: row.id,
      merchantId: row.merchantId,
      state: applicationState(row.outcome),
      name: row.name,
      nameAr: row.nameAr,
      storeType: { code: type.code, name: type.name, nameAr: type.nameAr, icon: type.icon },
      cityId: row.cityId,
      cityNameAr: city?.nameAr ?? '',
      cityNameEn: city?.nameEn ?? '',
      submittedAt: row.createdAt.toISOString(),
      decidedAt: row.decidedAt?.toISOString() ?? null,
      reason: row.outcome && row.outcome !== 'APPROVED' ? row.decisionReason : null,
      documents: await this.documentStates(row.merchantId, type.requiredDocuments, db),
      consoleUrl: this.env.MERCHANT_WEB_URL ?? null,
      signInEmail: (await this.accounts.contact(row.applicantId, db))?.email ?? null,
      mayApplyAgain:
        undecided === 0 && (await this.recentCount(row.applicantId, db)) < APPLICATION_LIMIT,
    };
  }
}
