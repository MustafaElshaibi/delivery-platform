import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { FileQueries } from '../../files/files.public.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import {
  cleanText,
  formatTime,
  type HoursInterval,
  nextOpening,
  openStatus,
  type OpenReason,
  parseMinimumOrder,
  parseTime,
  type StoreStatusValue,
  validatePrepTime,
  validateSchedule,
} from '../domain/merchant-rules.js';
import type { MerchantDocumentTypeValue, StoreTypeSummary } from '../domain/store-types.js';
import { storeNotFound } from './membership-access.js';
import { StoreCoverageService } from './store-coverage.service.js';
import { StoreTypeQueries, typeNotAvailable } from './store-types.queries.js';

export type DeliveryModeValue = 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
export type InventoryModeValue = 'AVAILABILITY_ONLY' | 'TRACKED';

export interface StoreView {
  id: string;
  merchantId: string;
  cityId: string;
  timezone: string;
  /** Currency of the merchant's market (D-004): code and minor-unit exponent, for display. */
  currency: { code: string; exponent: number };
  name: string;
  nameAr: string | null;
  /** store_types.code */
  kind: string;
  type: StoreTypeSummary & { asksMissingItems: boolean; hidesAddress: boolean };
  addressText: string;
  location: { lat: number; lng: number };
  phone: string | null;
  status: StoreStatusValue;
  deliveryMode: DeliveryModeValue;
  inventoryMode: InventoryModeValue;
  prepTimeMinutes: number;
  /** Minor units, decimal string; null = no minimum. */
  minimumOrderMinor: string | null;
  busyUntil: Date | null;
  hours: { dayOfWeek: number; opens: string; closes: string }[];
  closures: { id: string; startsAt: Date; endsAt: Date; reason: string }[];
  openNow: { open: boolean; reason: OpenReason };
  /** Pictures (T-MERCHANT-008); the URL is null when there is none or it was removed. */
  logoFileId: string | null;
  logoUrl: string | null;
  coverFileId: string | null;
  coverUrl: string | null;
}

export interface CreateStoreInput {
  name: string;
  nameAr?: string | null;
  kind: string;
  cityId: string;
  addressText: string;
  location: { lat: number; lng: number };
  phone?: string | null;
  deliveryMode: DeliveryModeValue;
  /** Default: the type's (D-010). */
  inventoryMode?: InventoryModeValue;
  prepTimeMinutes: number;
}

export interface MerchantStoreSettings {
  name?: string;
  nameAr?: string | null;
  phone?: string | null;
  prepTimeMinutes?: number;
  minimumOrderMinor?: string | null;
  /** A READY STORE_LOGO / STORE_COVER file the same member uploaded; null removes it. */
  logoFileId?: string | null;
  coverFileId?: string | null;
}

export interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

const MAX_BUSY_MINUTES = 240;

@Injectable()
export class StoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cities: CityQueries,
    private readonly markets: MarketQueries,
    private readonly audit: AuditLogService,
    private readonly coverage: StoreCoverageService,
    private readonly types: StoreTypeQueries,
    private readonly files: FileQueries,
  ) {}

  async view(
    storeId: string,
    db: TransactionClient = this.prisma,
    at = new Date(),
  ): Promise<StoreView> {
    const [view] = await this.views([storeId], db, at);
    if (!view) throw storeNotFound();
    return view;
  }

  /** Several branches in a fixed number of queries, in the order asked; unknown ids are left out. */
  async views(
    storeIds: readonly string[],
    db: TransactionClient = this.prisma,
    at = new Date(),
  ): Promise<StoreView[]> {
    if (storeIds.length === 0) return [];
    const rows = await db.store.findMany({
      where: { id: { in: [...storeIds] } },
      include: {
        merchant: { select: { status: true, marketId: true } },
        storeType: {
          select: {
            code: true,
            name: true,
            nameAr: true,
            icon: true,
            asksMissingItems: true,
            hidesAddress: true,
          },
        },
        hours: { orderBy: [{ dayOfWeek: 'asc' }, { opensMinute: 'asc' }] },
        closures: { where: { endsAt: { gt: at } }, orderBy: { startsAt: 'asc' } },
      },
    });
    const zones = await this.timezones(
      rows.map((s) => s.cityId),
      db,
    );
    const markets = new Map<string, { currencyCode: string; currencyExponent: number } | null>();
    for (const id of new Set(rows.map((s) => s.merchant.marketId))) {
      markets.set(id, await this.markets.get(id, db));
    }
    const logos = await this.files.publicFiles(
      'STORE_LOGO',
      rows.flatMap((s) => (s.logoFileId ? [s.logoFileId] : [])),
      db,
    );
    const covers = await this.files.publicFiles(
      'STORE_COVER',
      rows.flatMap((s) => (s.coverFileId ? [s.coverFileId] : [])),
      db,
    );
    const byId = new Map(rows.map((s) => [s.id, s]));
    return storeIds.flatMap((storeId) => {
      const s = byId.get(storeId);
      if (!s) return [];
      const timezone = zones.get(s.cityId)!;
      const market = markets.get(s.merchant.marketId);
      return [
        {
          id: s.id,
          merchantId: s.merchantId,
          cityId: s.cityId,
          timezone,
          currency: {
            code: market?.currencyCode ?? '',
            exponent: market?.currencyExponent ?? 0,
          },
          name: s.name,
          nameAr: s.nameAr,
          kind: s.kind,
          type: s.storeType,
          addressText: s.addressText,
          location: { lat: s.latitude, lng: s.longitude },
          phone: s.phone,
          status: s.status,
          deliveryMode: s.deliveryMode,
          inventoryMode: s.inventoryMode,
          prepTimeMinutes: s.prepTimeMinutes,
          minimumOrderMinor: s.minimumOrderMinor?.toString() ?? null,
          busyUntil: s.busyUntil,
          hours: s.hours.map((h) => ({
            dayOfWeek: h.dayOfWeek,
            opens: formatTime(h.opensMinute),
            closes: formatTime(h.closesMinute),
          })),
          closures: s.closures.map((c) => ({
            id: c.id,
            startsAt: c.startsAt,
            endsAt: c.endsAt,
            reason: c.reason,
          })),
          openNow: openStatus(
            {
              merchantStatus: s.merchant.status,
              storeStatus: s.status,
              timeZone: timezone,
              hours: s.hours,
              closures: s.closures,
              busyUntil: s.busyUntil,
            },
            at,
          ),
          logoFileId: s.logoFileId,
          logoUrl: s.logoFileId ? (logos.get(s.logoFileId)?.url ?? null) : null,
          coverFileId: s.coverFileId,
          coverUrl: s.coverFileId ? (covers.get(s.coverFileId)?.url ?? null) : null,
        },
      ];
    });
  }

  /**
   * What ordering a customer's list needs about many branches, in a fixed number of queries:
   * open at `at`, when a closed one opens next, and where it is (`hidesAddress` says whether
   * that point may be told).
   */
  async openFacts(storeIds: readonly string[], at = new Date()) {
    const rows = await this.prisma.store.findMany({
      where: { id: { in: [...storeIds] } },
      select: {
        id: true,
        cityId: true,
        status: true,
        busyUntil: true,
        latitude: true,
        longitude: true,
        merchant: { select: { status: true } },
        storeType: { select: { hidesAddress: true } },
        hours: { select: { dayOfWeek: true, opensMinute: true, closesMinute: true } },
        closures: { where: { endsAt: { gt: at } }, select: { startsAt: true, endsAt: true } },
      },
    });
    const zones = await this.timezones(
      rows.map((s) => s.cityId),
      this.prisma,
    );
    return rows.map((s) => {
      const input = {
        merchantStatus: s.merchant.status,
        storeStatus: s.status,
        timeZone: zones.get(s.cityId)!,
        hours: s.hours,
        closures: s.closures,
        busyUntil: s.busyUntil,
      };
      return {
        id: s.id,
        open: openStatus(input, at).open,
        opensNext: () => nextOpening(input, at),
        location: { lat: s.latitude, lng: s.longitude },
        hidesAddress: s.storeType.hidesAddress,
      };
    });
  }

  /** One lookup per distinct city. */
  private async timezones(cityIds: string[], db: TransactionClient) {
    const zones = new Map<string, string>();
    for (const id of new Set(cityIds)) {
      zones.set(id, (await this.cities.get(id, db))?.timezone ?? 'UTC');
    }
    return zones;
  }

  async listForMerchant(merchantId: string, onlyIds?: string[]): Promise<StoreView[]> {
    const rows = await this.prisma.store.findMany({
      where: { merchantId, ...(onlyIds ? { id: { in: onlyIds } } : {}) },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    return this.views(rows.map((r) => r.id));
  }

  /** Admin: create a branch. Its city must be in the merchant's market (also a DB trigger). */
  async create(merchantId: string, input: CreateStoreInput, actor: Actor): Promise<StoreView> {
    return this.prisma.$transaction(async (tx) =>
      this.view(await this.createIn(tx, merchantId, input, actor), tx),
    );
  }

  /**
   * The same inside the caller's transaction (a store application creates the merchant with its
   * first branch). The branch starts PAUSED with no coverage. Returns its id.
   */
  async createIn(
    tx: TransactionClient,
    merchantId: string,
    input: CreateStoreInput,
    actor: Actor,
  ): Promise<string> {
    const name = cleanText(input.name, 'name', 1, 150);
    const nameAr = input.nameAr ? cleanText(input.nameAr, 'nameAr', 1, 150) : null;
    const addressText = cleanText(input.addressText, 'addressText', 5, 500);
    const prepTimeMinutes = validatePrepTime(input.prepTimeMinutes);
    const { lat, lng } = input.location;
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || (lat === 0 && lng === 0)) {
      throw new DomainError('INVALID_INPUT', 'INVALID_LOCATION', 'The map location is not valid.');
    }
    const merchant = await tx.merchant.findUnique({ where: { id: merchantId } });
    if (!merchant) throw new DomainError('NOT_FOUND', 'MERCHANT_NOT_FOUND', 'Merchant not found.');
    const city = await this.cities.get(input.cityId, tx);
    if (!city) throw new DomainError('NOT_FOUND', 'CITY_NOT_FOUND', 'City not found.');
    if (city.marketId !== merchant.marketId) {
      throw new DomainError(
        'RULE_VIOLATION',
        'STORE_CITY_OUTSIDE_MARKET',
        "The branch's city is not in the merchant's market.",
      );
    }
    const type = await this.types.offered(input.kind, merchant.marketId, tx);
    if (!type) throw typeNotAvailable(input.kind);
    const inventoryMode = input.inventoryMode ?? type.defaultInventoryMode;
    const store = await tx.store.create({
      data: {
        merchantId,
        cityId: city.id,
        name,
        nameAr,
        kind: input.kind,
        addressText,
        latitude: lat,
        longitude: lng,
        phone: input.phone?.trim() || null,
        deliveryMode: input.deliveryMode,
        inventoryMode,
        prepTimeMinutes,
      },
    });
    await this.record(tx, actor, 'merchant.store_created', store.id, {
      merchantId,
      cityId: city.id,
      deliveryMode: input.deliveryMode,
      inventoryMode,
    });
    return store.id;
  }

  /** Admin-only settings that change dispatch, fee ownership or reservations (D-014, D-010). */
  async updateAdminSettings(
    storeId: string,
    input: { deliveryMode?: DeliveryModeValue },
    actor: Actor,
  ): Promise<StoreView> {
    if (input.deliveryMode === undefined) throw nothingToUpdate();
    return this.prisma.$transaction(async (tx) => {
      await this.mustExist(tx, storeId);
      await tx.store.update({
        where: { id: storeId },
        data: { ...input, version: { increment: 1 } },
      });
      await this.record(tx, actor, 'merchant.store_admin_settings_changed', storeId, { ...input });
      return this.view(storeId, tx);
    });
  }

  /**
   * Changes the inventory mode inside the caller's transaction. Only the catalog module calls
   * this, after it has prepared stock rows / checked reservations (see CatalogAdminService).
   */
  async setInventoryMode(
    tx: TransactionClient,
    storeId: string,
    mode: InventoryModeValue,
    actor: Actor,
  ): Promise<void> {
    await tx.store.update({
      where: { id: storeId },
      data: { inventoryMode: mode, version: { increment: 1 } },
    });
    await this.record(tx, actor, 'merchant.store_inventory_mode_changed', storeId, {
      inventoryMode: mode,
    });
  }

  /** Admin: suspend or lift a suspension (lifting returns the branch to PAUSED). */
  async setAdminSuspension(storeId: string, suspended: boolean, reason: string, actor: Actor) {
    const why = cleanText(reason, 'reason', 3, 300);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.store.updateMany({
        where: suspended
          ? { id: storeId, status: { not: 'SUSPENDED' } }
          : { id: storeId, status: 'SUSPENDED' },
        data: { status: suspended ? 'SUSPENDED' : 'PAUSED', version: { increment: 1 } },
      });
      if (updated.count === 0) {
        await this.mustExist(tx, storeId);
        throw stateConflict(suspended ? 'already suspended' : 'not suspended');
      }
      await this.record(
        tx,
        actor,
        suspended ? 'merchant.store_suspended' : 'merchant.store_unsuspended',
        storeId,
        {
          reason: why,
        },
      );
      return this.view(storeId, tx);
    });
  }

  /** Merchant: pause or open a branch (never lifts a platform suspension or reopens CLOSED). */
  async setMerchantStatus(storeId: string, status: 'ACTIVE' | 'PAUSED', actor: Actor) {
    return this.prisma.$transaction(async (tx) => {
      if (status === 'ACTIVE') {
        // Before the documents are read: a withdrawal of one waits for this, or this for it.
        await tx.$queryRaw`SELECT 1 FROM merchants m JOIN stores s ON s.merchant_id = m.id
          WHERE s.id = ${storeId}::uuid FOR NO KEY UPDATE OF m`;
        const store = await tx.store.findUnique({
          where: { id: storeId },
          select: {
            kind: true,
            merchantId: true,
            merchant: { select: { marketId: true, status: true } },
          },
        });
        if (!store) throw storeNotFound();
        const { status: owner } = store.merchant;
        if (owner === 'PENDING_REVIEW' || owner === 'REJECTED') {
          throw new DomainError(
            'FORBIDDEN',
            'MERCHANT_NOT_ACTIVE',
            'A branch opens only after the merchant is approved.',
          );
        }
        await this.types.assertMayOpen(
          { kind: store.kind, merchantId: store.merchantId, marketId: store.merchant.marketId },
          tx,
        );
      }
      if (status === 'ACTIVE' && !(await this.coverage.servesAnyone(storeId, tx))) {
        // T-GEO-008: a branch that serves no area would be open but invisible to everyone.
        await this.mustExist(tx, storeId);
        throw new DomainError(
          'RULE_VIOLATION',
          'COVERAGE_MISSING',
          'This branch has no delivery area yet. Ask the platform team to set its coverage.',
        );
      }
      const updated = await tx.store.updateMany({
        where: { id: storeId, status: { in: ['ACTIVE', 'PAUSED'] } },
        data: { status, version: { increment: 1 } },
      });
      if (updated.count === 0) {
        await this.mustExist(tx, storeId);
        throw stateConflict('the branch is suspended or closed');
      }
      await this.record(tx, actor, 'merchant.store_status_changed', storeId, { status });
      return this.view(storeId, tx);
    });
  }

  /**
   * Pauses the merchant's open branches whose type requires this document, inside the caller's
   * transaction. The caller holds the merchant row lock and has checked that no accepted
   * document of the type is left. Returns how many were paused.
   */
  async pauseForMissingDocument(
    tx: TransactionClient,
    merchantId: string,
    documentType: MerchantDocumentTypeValue,
    actor: Actor,
    documentId: string,
  ): Promise<number> {
    const open = await tx.store.findMany({
      where: {
        merchantId,
        status: 'ACTIVE',
        storeType: { requiredDocuments: { has: documentType } },
      },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    let paused = 0;
    for (const { id } of open) {
      const { count } = await tx.store.updateMany({
        where: { id, status: 'ACTIVE' },
        data: { status: 'PAUSED', version: { increment: 1 } },
      });
      if (count === 0) continue;
      paused += 1;
      await this.record(tx, actor, 'merchant.store_status_changed', id, {
        status: 'PAUSED',
        reason: 'required_document_withdrawn',
        documentType,
        documentId,
      });
    }
    return paused;
  }

  async updateMerchantSettings(storeId: string, input: MerchantStoreSettings, actor: Actor) {
    const data: {
      name?: string;
      nameAr?: string | null;
      phone?: string | null;
      prepTimeMinutes?: number;
      minimumOrderMinor?: bigint | null;
      logoFileId?: string | null;
      coverFileId?: string | null;
    } = {};
    if (input.name !== undefined) data.name = cleanText(input.name, 'name', 1, 150);
    if (input.nameAr !== undefined)
      data.nameAr = input.nameAr ? cleanText(input.nameAr, 'nameAr', 1, 150) : null;
    if (input.phone !== undefined) data.phone = input.phone?.trim() || null;
    if (input.prepTimeMinutes !== undefined)
      data.prepTimeMinutes = validatePrepTime(input.prepTimeMinutes);
    if (input.minimumOrderMinor !== undefined)
      data.minimumOrderMinor = parseMinimumOrder(input.minimumOrderMinor);
    for (const [field, purpose] of [
      ['logoFileId', 'STORE_LOGO'],
      ['coverFileId', 'STORE_COVER'],
    ] as const) {
      const fileId = input[field];
      if (fileId === undefined) continue;
      if (
        fileId !== null &&
        !(await this.files.isAttachable(purpose, fileId, actor.principal.userId))
      ) {
        throw new DomainError('INVALID_INPUT', 'IMAGE_NOT_USABLE', 'This picture cannot be used.', [
          { field, issue: 'a finished picture of this kind that you uploaded' },
        ]);
      }
      data[field] = fileId;
    }
    if (Object.keys(data).length === 0) throw nothingToUpdate();
    return this.prisma.$transaction(async (tx) => {
      await tx.store.update({
        where: { id: storeId },
        data: { ...data, version: { increment: 1 } },
      });
      await this.record(tx, actor, 'merchant.store_settings_changed', storeId, {
        changed: Object.keys(data),
      });
      return this.view(storeId, tx);
    });
  }

  /** Replaces the whole weekly schedule atomically. */
  async replaceHours(
    storeId: string,
    intervals: { dayOfWeek: number; opens: string; closes: string }[],
    actor: Actor,
  ): Promise<StoreView> {
    const parsed: HoursInterval[] = intervals.map((i, k) => ({
      dayOfWeek: i.dayOfWeek,
      opensMinute: parseTime(i.opens, `intervals[${k}].opens`),
      closesMinute: parseTime(i.closes, `intervals[${k}].closes`, true),
    }));
    validateSchedule(parsed);
    return this.prisma.$transaction(async (tx) => {
      await tx.storeHours.deleteMany({ where: { storeId } });
      if (parsed.length > 0)
        await tx.storeHours.createMany({ data: parsed.map((p) => ({ ...p, storeId })) });
      await tx.store.update({ where: { id: storeId }, data: { version: { increment: 1 } } });
      await this.record(tx, actor, 'merchant.store_hours_replaced', storeId, {
        intervals: parsed.length,
      });
      return this.view(storeId, tx);
    });
  }

  async addClosure(
    storeId: string,
    input: { startsAt: Date; endsAt: Date; reason: string },
    actor: Actor,
  ): Promise<StoreView> {
    const reason = cleanText(input.reason, 'reason', 1, 300);
    if (
      !(input.endsAt.getTime() > input.startsAt.getTime()) ||
      input.endsAt.getTime() <= Date.now()
    ) {
      throw new DomainError(
        'INVALID_INPUT',
        'INVALID_CLOSURE',
        'The closure period is not valid.',
        [{ field: 'endsAt', issue: 'must be after startsAt and in the future' }],
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const closure = await tx.storeClosure.create({
        data: {
          storeId,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          reason,
          createdById: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'merchant.store_closure_added', storeId, {
        closureId: closure.id,
      });
      return this.view(storeId, tx);
    });
  }

  async removeClosure(storeId: string, closureId: string, actor: Actor): Promise<StoreView> {
    return this.prisma.$transaction(async (tx) => {
      const removed = await tx.storeClosure.deleteMany({ where: { id: closureId, storeId } });
      if (removed.count === 0)
        throw new DomainError('NOT_FOUND', 'CLOSURE_NOT_FOUND', 'Closure not found.');
      await this.record(tx, actor, 'merchant.store_closure_removed', storeId, { closureId });
      return this.view(storeId, tx);
    });
  }

  /** Busy mode: no new orders for `minutes` (null clears it). */
  async setBusy(storeId: string, minutes: number | null, actor: Actor): Promise<StoreView> {
    if (
      minutes !== null &&
      (!Number.isInteger(minutes) || minutes < 5 || minutes > MAX_BUSY_MINUTES)
    ) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Busy time is not valid.', [
        { field: 'minutes', issue: `5–${MAX_BUSY_MINUTES}` },
      ]);
    }
    const busyUntil = minutes === null ? null : new Date(Date.now() + minutes * 60_000);
    return this.prisma.$transaction(async (tx) => {
      await tx.store.update({
        where: { id: storeId },
        data: { busyUntil, version: { increment: 1 } },
      });
      await this.record(tx, actor, 'merchant.store_busy_changed', storeId, { minutes });
      return this.view(storeId, tx);
    });
  }

  private async mustExist(tx: TransactionClient, storeId: string): Promise<void> {
    if (!(await tx.store.findUnique({ where: { id: storeId }, select: { id: true } })))
      throw storeNotFound();
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    storeId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType: 'store',
        resourceId: storeId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

const nothingToUpdate = () =>
  new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.', [
    { issue: 'send at least one field' },
  ]);
const stateConflict = (issue: string) =>
  new DomainError(
    'CONFLICT',
    'STORE_STATE_CONFLICT',
    'The branch is not in a state that allows this.',
    [{ issue }],
  );
