import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  assertRecentAuth,
  Permission,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { cleanText } from '../domain/merchant-rules.js';
import {
  assertStoreTypeCode,
  loosensRegulation,
  type MerchantDocumentTypeValue,
  type StoreTypeIcon,
} from '../domain/store-types.js';
import type { InventoryModeValue } from './store.service.js';

export interface StoreTypeInput {
  name: string;
  nameAr: string;
  icon: StoreTypeIcon;
  sortOrder?: number;
  status?: 'ACTIVE' | 'INACTIVE';
  defaultInventoryMode: InventoryModeValue;
  asksMissingItems?: boolean;
  sellsFood?: boolean;
  hidesAddress?: boolean;
  regulated?: boolean;
  requiredDocuments?: MerchantDocumentTypeValue[];
}
export type CreateStoreTypeInput = StoreTypeInput & { code: string };
export type UpdateStoreTypeInput = Partial<StoreTypeInput> & {
  expectedVersion: number;
  reason?: string;
};

export interface StoreTypeView {
  id: string;
  code: string;
  name: string;
  nameAr: string;
  icon: string;
  sortOrder: number;
  status: 'ACTIVE' | 'INACTIVE';
  defaultInventoryMode: InventoryModeValue;
  asksMissingItems: boolean;
  sellsFood: boolean;
  hidesAddress: boolean;
  regulated: boolean;
  requiredDocuments: MerchantDocumentTypeValue[];
  version: number;
  createdAt: Date;
  updatedAt: Date;
  /** Branches of this type, whatever their status. */
  branchCount: number;
  markets: {
    marketId: string;
    code: string;
    name: string;
    enabled: boolean;
    laterOrdersAllowed: boolean;
    branchCount: number;
  }[];
}

export interface StoreTypeActor {
  principal: Principal;
  ctx: RequestContext;
}

/** Platform administration of store types (D-068). Every change is audited. */
@Injectable()
export class StoreTypesAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly audit: AuditLogService,
  ) {}

  async list(): Promise<StoreTypeView[]> {
    return this.views(this.prisma);
  }

  async create(input: CreateStoreTypeInput, actor: StoreTypeActor): Promise<StoreTypeView> {
    const code = assertStoreTypeCode(input.code);
    const taken = () =>
      new DomainError(
        'CONFLICT',
        'STORE_TYPE_CODE_TAKEN',
        'A store type with this code already exists.',
      );
    if (await this.prisma.storeType.findUnique({ where: { code } })) throw taken();
    return this.prisma
      .$transaction(async (tx) => {
        const row = await tx.storeType.create({
          data: {
            code,
            name: cleanText(input.name, 'name', 1, 80),
            nameAr: cleanText(input.nameAr, 'nameAr', 1, 80),
            icon: input.icon,
            sortOrder: input.sortOrder ?? 0,
            status: input.status ?? 'ACTIVE',
            defaultInventoryMode: input.defaultInventoryMode,
            asksMissingItems: input.asksMissingItems ?? false,
            // The shorter limit unless said otherwise (D-074i).
            sellsFood: input.sellsFood ?? true,
            hidesAddress: input.hidesAddress ?? false,
            regulated: input.regulated ?? false,
            requiredDocuments: [...new Set(input.requiredDocuments ?? [])],
          },
        });
        await this.record(tx, actor, 'store_type.created', row.id, {
          code,
          status: row.status,
          regulated: row.regulated,
          hidesAddress: row.hidesAddress,
          requiredDocuments: row.requiredDocuments,
        });
        return this.view(tx, row.id);
      })
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === 'P2002') throw taken(); // concurrent create
        throw error;
      });
  }

  async update(
    storeTypeId: string,
    input: UpdateStoreTypeInput,
    actor: StoreTypeActor,
  ): Promise<StoreTypeView> {
    const { expectedVersion, reason, ...fields } = input;
    const changed = Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    if (changed.length === 0) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.', [
        { issue: 'send at least one field' },
      ]);
    }
    return this.prisma.$transaction(async (tx) => {
      const before = await this.locked(tx, storeTypeId);
      if (before.version !== expectedVersion) {
        throw new DomainError(
          'CONFLICT',
          'STORE_TYPE_VERSION_CONFLICT',
          'Someone else changed this type. Load it again.',
        );
      }
      const loosening = loosensRegulation(before, {
        regulated: fields.regulated ?? before.regulated,
        requiredDocuments: fields.requiredDocuments ?? before.requiredDocuments,
      });
      let why: string | null = reason?.trim() || null;
      if (loosening) why = this.strong(actor, reason);
      // The row lock also holds back a branch being created: its foreign key needs this row.
      const branches = await tx.store.count({ where: { kind: before.code } });
      if (fields.status === 'INACTIVE' && before.status !== 'INACTIVE' && branches > 0) {
        why = requireReason(reason);
      }
      // Showing addresses that were hidden exposes people's homes (D-068).
      if (before.hidesAddress && fields.hidesAddress === false && branches > 0) {
        assertRecentAuth(actor.principal);
        why = requireReason(reason);
      }
      await tx.storeType.update({
        where: { id: storeTypeId },
        data: {
          ...fields,
          ...(fields.name !== undefined ? { name: cleanText(fields.name, 'name', 1, 80) } : {}),
          ...(fields.nameAr !== undefined
            ? { nameAr: cleanText(fields.nameAr, 'nameAr', 1, 80) }
            : {}),
          ...(fields.requiredDocuments !== undefined
            ? { requiredDocuments: [...new Set(fields.requiredDocuments)] }
            : {}),
          version: { increment: 1 },
        },
      });
      await this.record(tx, actor, 'store_type.updated', storeTypeId, {
        code: before.code,
        changed,
        before: Object.fromEntries(changed.map((k) => [k, before[k as keyof typeof before]])),
        after: fields,
        ...(why ? { reason: why } : {}),
      });
      return this.view(tx, storeTypeId);
    });
  }

  /**
   * Offers or withdraws a type in a market. Withdrawing stops new branches, browsing and orders
   * there; placed orders finish. Enabling a regulated type needs `markets.activate`, step-up and
   * a reason (the approval reference, D-069).
   */
  async setMarket(
    storeTypeId: string,
    marketId: string,
    input: { enabled: boolean; reason?: string },
    actor: StoreTypeActor,
  ): Promise<StoreTypeView> {
    return this.prisma.$transaction(async (tx) => {
      const type = await this.locked(tx, storeTypeId);
      if (!(await this.markets.get(marketId, tx))) {
        throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
      }
      const why =
        type.regulated && input.enabled
          ? this.strong(actor, input.reason)
          : input.reason?.trim() || null;
      const key = { storeTypeId_marketId: { storeTypeId, marketId } };
      const current = await tx.storeTypeMarket.findUnique({ where: key });
      if ((current?.enabled ?? false) !== input.enabled) {
        await tx.storeTypeMarket.upsert({
          where: key,
          create: {
            storeTypeId,
            marketId,
            enabled: input.enabled,
            updatedBy: actor.principal.userId,
          },
          update: { enabled: input.enabled, updatedBy: actor.principal.userId },
        });
        await this.record(
          tx,
          actor,
          input.enabled ? 'store_type.market_enabled' : 'store_type.market_disabled',
          storeTypeId,
          { code: type.code, marketId, ...(why ? { reason: why } : {}) },
        );
      }
      return this.view(tx, storeTypeId);
    });
  }

  /**
   * D-102: whether stores of this kind may offer orders for a later time in this market. Allowing
   * it for a regulated type needs what enabling the type needs; withdrawing is always possible
   * and leaves placed orders as they are.
   */
  async setLaterOrders(
    storeTypeId: string,
    marketId: string,
    input: { allowed: boolean; reason?: string },
    actor: StoreTypeActor,
  ): Promise<StoreTypeView> {
    return this.prisma.$transaction(async (tx) => {
      const type = await this.locked(tx, storeTypeId);
      if (!(await this.markets.get(marketId, tx))) {
        throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
      }
      const why =
        type.regulated && input.allowed
          ? this.strong(actor, input.reason)
          : input.reason?.trim() || null;
      const key = { storeTypeId_marketId: { storeTypeId, marketId } };
      const current = await tx.storeTypeMarket.findUnique({ where: key });
      if ((current?.laterOrdersAllowed ?? false) !== input.allowed) {
        await tx.storeTypeMarket.upsert({
          where: key,
          create: {
            storeTypeId,
            marketId,
            enabled: false,
            laterOrdersAllowed: input.allowed,
            updatedBy: actor.principal.userId,
          },
          update: { laterOrdersAllowed: input.allowed, updatedBy: actor.principal.userId },
        });
        await this.record(
          tx,
          actor,
          input.allowed ? 'store_type.later_orders_allowed' : 'store_type.later_orders_withdrawn',
          storeTypeId,
          { code: type.code, marketId, ...(why ? { reason: why } : {}) },
        );
      }
      return this.view(tx, storeTypeId);
    });
  }

  private strong(actor: StoreTypeActor, reason: string | undefined): string {
    if (!actor.principal.permissions.has(Permission.MARKETS_ACTIVATE)) {
      throw new DomainError(
        'FORBIDDEN',
        'ACTIVATION_NOT_PERMITTED',
        'Only a super administrator can do this for a regulated store type.',
      );
    }
    assertRecentAuth(actor.principal);
    return requireReason(reason);
  }

  /** The row, locked, so a flag change and a market switch cannot pass each other. */
  private async locked(tx: TransactionClient, storeTypeId: string) {
    await tx.$queryRaw`SELECT 1 FROM store_types WHERE id = ${storeTypeId}::uuid FOR UPDATE`;
    const row = await tx.storeType.findUnique({ where: { id: storeTypeId } });
    if (!row) {
      throw new DomainError('NOT_FOUND', 'STORE_TYPE_NOT_FOUND', 'Store type not found.');
    }
    return row;
  }

  private async view(db: TransactionClient, storeTypeId: string): Promise<StoreTypeView> {
    return (await this.views(db, storeTypeId))[0]!;
  }

  private async views(db: TransactionClient, onlyId?: string): Promise<StoreTypeView[]> {
    const types = await db.storeType.findMany({
      where: onlyId ? { id: onlyId } : {},
      include: { markets: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    // Stores and merchants are both this module's tables; one grouped query for the whole list.
    const counts = await db.$queryRaw<{ kind: string; marketId: string; count: number }[]>`
      SELECT s.kind, m.market_id AS "marketId", count(*)::int AS count
        FROM stores s JOIN merchants m ON m.id = s.merchant_id
       GROUP BY s.kind, m.market_id`;
    const markets = await this.markets.list();
    return types.map(({ markets: switches, ...type }) => {
      const own = counts.filter((c) => c.kind === type.code);
      return {
        ...type,
        branchCount: own.reduce((sum, c) => sum + c.count, 0),
        markets: markets.map((market) => ({
          marketId: market.id,
          code: market.code,
          name: market.name,
          enabled: switches.some((s) => s.marketId === market.id && s.enabled),
          laterOrdersAllowed: switches.some(
            (s) => s.marketId === market.id && s.laterOrdersAllowed,
          ),
          branchCount: own.find((c) => c.marketId === market.id)?.count ?? 0,
        })),
      };
    });
  }

  private record(
    tx: TransactionClient,
    actor: StoreTypeActor,
    action: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType: 'store_type',
        resourceId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

function requireReason(reason: string | undefined): string {
  const value = reason?.trim() ?? '';
  if (value.length < 3) {
    throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Give a reason for this change.', [
      { field: 'reason', issue: 'required (3–500 characters)' },
    ]);
  }
  return value;
}
