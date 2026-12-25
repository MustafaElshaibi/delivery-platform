import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver, type PolicyValue } from '../../configuration/configuration.public.js';
import { CityQueries } from '../../geo/geo.public.js';
import { type LaterStore, type LaterWindow, laterWindows } from '../domain/later-windows.js';
import { storeNotFound } from './membership-access.js';
import type { Actor } from './store.service.js';
import { offeredIn } from './store-types.queries.js';

/** Why a store offers no later time, the first that applies. */
export type LaterUnavailableReason =
  | 'OFF_IN_MARKET'
  | 'STORE_TYPE_NOT_ALLOWED'
  | 'STOCK_COUNTED'
  | 'SWITCHED_OFF'
  | 'STORE_NOT_ACTIVE';

export type LaterPolicy = PolicyValue<'order.scheduled'>;

export interface LaterFacts {
  marketId: string;
  policy: LaterPolicy;
  /** Null when the store may offer later times. */
  reason: LaterUnavailableReason | null;
  store: LaterStore;
  ordersPerWindow: number;
}

export interface LaterSettingsView {
  /** The owner allows this kind of store in this market (D-102). */
  allowed: boolean;
  enabled: boolean;
  /** Why customers are offered nothing now; null when windows can be offered. */
  unavailableReason: LaterUnavailableReason | null;
  minNoticeMinutes: number | null;
  ordersPerWindow: number | null;
  /** The market's values the store's own are measured against. */
  market: {
    minNoticeMinutes: number;
    ordersPerWindow: number;
    daysAhead: number;
    windowMinutes: number;
  };
}

export interface LaterSettingsInput {
  enabled?: boolean;
  /** Null: back to the market's notice. */
  minNoticeMinutes?: number | null;
  /** Null: back to the market's number. */
  ordersPerWindow?: number | null;
}

/**
 * Which stores offer orders for a later time and which windows (T-ORDER-011): the market's
 * setting, the owner's permission for the kind of store, and the store's own switch (D-102).
 */
@Injectable()
export class LaterOrders {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly cities: CityQueries,
    private readonly audit: AuditLogService,
  ) {}

  async facts(
    storeId: string,
    db: TransactionClient = this.prisma,
    now = new Date(),
  ): Promise<LaterFacts> {
    const s = await db.store.findUnique({
      where: { id: storeId },
      include: {
        merchant: { select: { status: true, marketId: true } },
        hours: { select: { dayOfWeek: true, opensMinute: true, closesMinute: true } },
        closures: { where: { endsAt: { gt: now } }, select: { startsAt: true, endsAt: true } },
      },
    });
    if (!s) throw storeNotFound();
    const marketId = s.merchant.marketId;
    const policy = await this.policies.require('order.scheduled', { marketId }, db);
    const type = await db.storeType.findFirst({
      where: { code: s.kind, ...offeredIn(marketId) },
      select: { markets: { where: { marketId }, select: { laterOrdersAllowed: true } } },
    });
    const reason: LaterUnavailableReason | null = !policy.enabled
      ? 'OFF_IN_MARKET'
      : !type?.markets[0]?.laterOrdersAllowed
        ? 'STORE_TYPE_NOT_ALLOWED'
        : // D-106: the first version has no rule for stock held for a later day.
          s.inventoryMode !== 'AVAILABILITY_ONLY'
          ? 'STOCK_COUNTED'
          : !s.laterOrdersEnabled
            ? 'SWITCHED_OFF'
            : s.status !== 'ACTIVE' || s.merchant.status !== 'ACTIVE'
              ? 'STORE_NOT_ACTIVE'
              : null;
    return {
      marketId,
      policy,
      reason,
      store: {
        timeZone: (await this.cities.get(s.cityId, db))?.timezone ?? 'UTC',
        hours: s.hours,
        closures: s.closures,
        prepTimeMinutes: s.prepTimeMinutes,
        noticeMinutes: s.laterOrdersMinNoticeMinutes,
      },
      ordersPerWindow: s.laterOrdersPerWindow ?? policy.defaultOrdersPerWindow,
    };
  }

  /** The windows open for choosing at `now`, before capacity; none when the store offers none. */
  windowsOf(facts: LaterFacts, now = new Date()): LaterWindow[] {
    return facts.reason ? [] : laterWindows(facts.policy, facts.store, now);
  }

  /**
   * Whether these branches can serve what they promised: paused, suspended or closed ones, and
   * the closures ahead (D-108: a later closure cancels nothing; people see the orders).
   */
  async availability(
    storeIds: readonly string[],
    now: Date,
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, { active: boolean; closures: { startsAt: Date; endsAt: Date }[] }>> {
    if (storeIds.length === 0) return new Map();
    const rows = await db.store.findMany({
      where: { id: { in: [...new Set(storeIds)] } },
      select: {
        id: true,
        status: true,
        merchant: { select: { status: true } },
        closures: { where: { endsAt: { gt: now } }, select: { startsAt: true, endsAt: true } },
      },
    });
    return new Map(
      rows.map((s) => [
        s.id,
        {
          active: s.status === 'ACTIVE' && s.merchant.status === 'ACTIVE',
          closures: s.closures,
        },
      ]),
    );
  }

  async settings(storeId: string, db: TransactionClient = this.prisma): Promise<LaterSettingsView> {
    const facts = await this.facts(storeId, db);
    const s = await db.store.findUniqueOrThrow({
      where: { id: storeId },
      select: {
        kind: true,
        laterOrdersEnabled: true,
        laterOrdersMinNoticeMinutes: true,
        laterOrdersPerWindow: true,
      },
    });
    return {
      allowed: await this.allowed(s.kind, facts.marketId, db),
      enabled: s.laterOrdersEnabled,
      unavailableReason: facts.reason,
      minNoticeMinutes: s.laterOrdersMinNoticeMinutes,
      ordersPerWindow: s.laterOrdersPerWindow,
      market: {
        minNoticeMinutes: facts.policy.minNoticeMinutes,
        ordersPerWindow: facts.policy.defaultOrdersPerWindow,
        daysAhead: facts.policy.daysAhead,
        windowMinutes: facts.policy.windowMinutes,
      },
    };
  }

  /**
   * The store's switch, notice and places per window (D-102, D-107). Switching off is always
   * possible; anything else only while the owner allows this kind of store here.
   */
  async update(
    storeId: string,
    input: LaterSettingsInput,
    actor: Actor,
  ): Promise<LaterSettingsView> {
    const data: {
      laterOrdersEnabled?: boolean;
      laterOrdersMinNoticeMinutes?: number | null;
      laterOrdersPerWindow?: number | null;
    } = {};
    if (input.enabled !== undefined) data.laterOrdersEnabled = input.enabled;
    if (input.minNoticeMinutes !== undefined) {
      data.laterOrdersMinNoticeMinutes = input.minNoticeMinutes;
    }
    if (input.ordersPerWindow !== undefined) data.laterOrdersPerWindow = input.ordersPerWindow;
    if (Object.keys(data).length === 0) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.');
    }
    const onlyOff = input.enabled === false && Object.keys(data).length === 1;
    return this.prisma.$transaction(async (tx) => {
      const current = await this.settings(storeId, tx);
      if (!onlyOff && !current.allowed) {
        throw new DomainError(
          'RULE_VIOLATION',
          'LATER_ORDERS_NOT_ALLOWED',
          'Orders for a later time are not available to this store.',
        );
      }
      await tx.store.update({
        where: { id: storeId },
        data: { ...data, version: { increment: 1 } },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'merchant.store_later_orders_changed',
          resourceType: 'store',
          resourceId: storeId,
          requestId: actor.ctx.requestId ?? null,
          metadata: { ...input },
        },
        tx,
      );
      return this.settings(storeId, tx);
    });
  }

  /** D-102: the market switched on, the kind allowed there and offered, stock not counted. */
  private async allowed(kind: string, marketId: string, db: TransactionClient): Promise<boolean> {
    const policy = await this.policies.require('order.scheduled', { marketId }, db);
    if (!policy.enabled) return false;
    const type = await db.storeType.findFirst({
      where: { code: kind, ...offeredIn(marketId) },
      select: { markets: { where: { marketId }, select: { laterOrdersAllowed: true } } },
    });
    return type?.markets[0]?.laterOrdersAllowed === true;
  }
}
