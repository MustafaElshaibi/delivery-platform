import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { FileQueries, FileRemovalRules, FileTakedown } from '../../files/files.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MerchantQueries, StoreTypeQueries } from '../../merchants/merchants.public.js';
import {
  altText,
  assertPeriod,
  BANNERS_PER_MARKET,
  type BannerState,
  bannerState,
} from '../domain/banner-rules.js';

/** Where a banner leads: one store or one store type, never a web address. */
export type BannerLinkInput =
  { type: 'STORE'; storeId: string } | { type: 'STORE_TYPE'; storeTypeCode: string };

export interface BannerInput {
  imageFileId: string;
  altAr: string;
  altEn: string;
  link?: BannerLinkInput | null;
  startsAt: Date;
  endsAt: Date;
  position: number;
  enabled: boolean;
}

/** A field left out is kept; `link: null` removes the link. */
export type BannerChange = Partial<BannerInput> & { expectedVersion: number };

export interface BannerLinkView {
  type: 'STORE' | 'STORE_TYPE';
  storeId: string | null;
  storeTypeCode: string | null;
  name: string;
  nameAr: string | null;
  /** False while customers cannot see it whatever their address: paused, closed or switched off. */
  available: boolean;
}

export interface BannerView {
  id: string;
  marketId: string;
  imageFileId: string;
  imageUrl: string | null;
  altAr: string;
  altEn: string;
  link: BannerLinkView | null;
  startsAt: Date;
  endsAt: Date;
  position: number;
  enabled: boolean;
  /** At the server's clock now. */
  state: BannerState;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface BannerTargets {
  stores: { id: string; name: string; nameAr: string | null; status: string }[];
  storeTypes: { code: string; name: string; nameAr: string }[];
}

export interface BannerActor {
  principal: Principal;
  ctx: RequestContext;
}

type Row = {
  id: string;
  marketId: string;
  imageFileId: string;
  altAr: string;
  altEn: string;
  storeId: string | null;
  storeTypeCode: string | null;
  startsAt: Date;
  endsAt: Date;
  position: number;
  enabled: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export const BANNER_ORDER = [
  { position: 'asc' as const },
  { createdAt: 'asc' as const },
  { id: 'asc' as const },
];

const TARGET_STORES_MAX = 50;

const notFound = () => new DomainError('NOT_FOUND', 'BANNER_NOT_FOUND', 'Banner not found.');
const linkInvalid = (field: string) =>
  new DomainError(
    'INVALID_INPUT',
    'BANNER_LINK_INVALID',
    'The banner cannot link there: it is not in this market.',
    [{ field, issue: 'not a store or store type of this market' }],
  );
const imageInUse = () =>
  new DomainError('CONFLICT', 'BANNER_IMAGE_IN_USE', 'Another banner already uses this picture.');

/**
 * Home banners as staff manage them (T-CONTENT-001, D-070). Every change is audited. A removed
 * banner keeps its row; its picture is deleted.
 */
@Injectable()
export class BannerAdmin implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly stores: MerchantQueries,
    private readonly types: StoreTypeQueries,
    private readonly files: FileQueries,
    private readonly removal: FileRemovalRules,
    private readonly takedown: FileTakedown,
    private readonly audit: AuditLogService,
  ) {}

  onModuleInit(): void {
    // A picture a banner shows leaves only with the banner, or when it is replaced.
    this.removal.register('HOME_BANNER', async (fileId) => {
      const using = await this.prisma.banner.count({
        where: { imageFileId: fileId, removedAt: null },
      });
      return using === 0;
    });
  }

  async list(marketId: string): Promise<BannerView[]> {
    await this.market(marketId);
    const rows = await this.prisma.banner.findMany({
      where: { marketId, removedAt: null },
      orderBy: BANNER_ORDER,
    });
    return this.views(rows);
  }

  /** What a banner of this market can link to. */
  async targets(marketId: string, q: string | undefined): Promise<BannerTargets> {
    await this.market(marketId);
    const [stores, storeTypes] = await Promise.all([
      this.stores.storesOfMarket(marketId, q?.trim() || undefined, TARGET_STORES_MAX),
      this.types.offeredList(marketId),
    ]);
    return { stores, storeTypes };
  }

  async create(marketId: string, input: BannerInput, actor: BannerActor): Promise<BannerView> {
    await this.market(marketId);
    assertPeriod(input.startsAt, input.endsAt);
    const altAr = altText(input.altAr, 'altAr');
    const altEn = altText(input.altEn, 'altEn');
    await this.assertPicture(input.imageFileId, actor);
    const row = await this.prisma
      .$transaction(async (tx) => {
        // One market's banners are counted one creation at a time.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`banners:${marketId}`}))`;
        const count = await tx.banner.count({ where: { marketId, removedAt: null } });
        if (count >= BANNERS_PER_MARKET) {
          throw new DomainError(
            'RULE_VIOLATION',
            'BANNER_LIMIT_REACHED',
            `This market already has ${BANNERS_PER_MARKET} banners. Remove one first.`,
          );
        }
        const link = await this.link(tx, marketId, input.link ?? null);
        const created = await tx.banner.create({
          data: {
            marketId,
            imageFileId: input.imageFileId,
            altAr,
            altEn,
            ...link,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            position: input.position,
            enabled: input.enabled,
            createdById: actor.principal.userId,
            updatedById: actor.principal.userId,
          },
        });
        await this.record(tx, actor, 'banner.created', created.id, {
          marketId,
          ...facts(created),
        });
        return created;
      })
      .catch(uniqueImage);
    return (await this.views([row]))[0]!;
  }

  async update(bannerId: string, change: BannerChange, actor: BannerActor): Promise<BannerView> {
    const { expectedVersion, ...fields } = change;
    if (Object.values(fields).every((v) => v === undefined)) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.', [
        { issue: 'send at least one field' },
      ]);
    }
    const row = await this.prisma
      .$transaction(async (tx) => {
        const before = await this.locked(tx, bannerId, expectedVersion);
        const startsAt = fields.startsAt ?? before.startsAt;
        const endsAt = fields.endsAt ?? before.endsAt;
        assertPeriod(startsAt, endsAt);
        const replaced =
          fields.imageFileId !== undefined && fields.imageFileId !== before.imageFileId;
        if (replaced) await this.assertPicture(fields.imageFileId!, actor);
        // A link already there is not judged again, so an old banner can still be switched off.
        const link =
          fields.link === undefined || sameLink(before, fields.link)
            ? {}
            : await this.link(tx, before.marketId, fields.link);
        const after = await tx.banner.update({
          where: { id: bannerId },
          data: {
            ...(replaced ? { imageFileId: fields.imageFileId! } : {}),
            ...(fields.altAr === undefined ? {} : { altAr: altText(fields.altAr, 'altAr') }),
            ...(fields.altEn === undefined ? {} : { altEn: altText(fields.altEn, 'altEn') }),
            ...link,
            startsAt,
            endsAt,
            position: fields.position ?? before.position,
            enabled: fields.enabled ?? before.enabled,
            version: { increment: 1 },
            updatedById: actor.principal.userId,
          },
        });
        if (replaced) {
          await this.takedown.markDeleted(
            tx,
            'HOME_BANNER',
            before.imageFileId,
            actor.principal.userId,
          );
        }
        await this.record(tx, actor, 'banner.updated', bannerId, {
          marketId: before.marketId,
          before: facts(before),
          after: facts(after),
        });
        return after;
      })
      .catch(uniqueImage);
    return (await this.views([row]))[0]!;
  }

  async remove(bannerId: string, expectedVersion: number, actor: BannerActor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await this.locked(tx, bannerId, expectedVersion);
      await tx.banner.update({
        where: { id: bannerId },
        data: {
          removedAt: new Date(),
          version: { increment: 1 },
          updatedById: actor.principal.userId,
        },
      });
      await this.takedown.markDeleted(
        tx,
        'HOME_BANNER',
        before.imageFileId,
        actor.principal.userId,
      );
      await this.record(tx, actor, 'banner.removed', bannerId, {
        marketId: before.marketId,
        ...facts(before),
      });
    });
  }

  private async market(marketId: string): Promise<void> {
    if (!(await this.markets.get(marketId))) {
      throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    }
  }

  private async assertPicture(fileId: string, actor: BannerActor): Promise<void> {
    if (!(await this.files.isAttachable('HOME_BANNER', fileId, actor.principal.userId))) {
      throw new DomainError(
        'INVALID_INPUT',
        'IMAGE_NOT_USABLE',
        'Upload the picture first, then use it here.',
        [{ field: 'imageFileId', issue: 'not a finished banner picture you uploaded' }],
      );
    }
  }

  /** The link columns, after checking that the target exists and belongs to the market. */
  private async link(
    tx: TransactionClient,
    marketId: string,
    link: BannerLinkInput | null,
  ): Promise<{ storeId: string | null; storeTypeCode: string | null }> {
    if (link === null) return { storeId: null, storeTypeCode: null };
    if (link.type === 'STORE') {
      const store = await this.stores.storeContext(link.storeId, tx);
      if (!store || store.marketId !== marketId || store.storeStatus === 'CLOSED') {
        throw linkInvalid('link.storeId');
      }
      return { storeId: link.storeId, storeTypeCode: null };
    }
    if (!(await this.types.offered(link.storeTypeCode, marketId, tx))) {
      throw linkInvalid('link.storeTypeCode');
    }
    return { storeId: null, storeTypeCode: link.storeTypeCode };
  }

  private async locked(
    tx: TransactionClient,
    bannerId: string,
    expectedVersion: number,
  ): Promise<Row> {
    await tx.$queryRaw`SELECT 1 FROM banners WHERE id = ${bannerId}::uuid FOR NO KEY UPDATE`;
    const row = await tx.banner.findFirst({ where: { id: bannerId, removedAt: null } });
    if (!row) throw notFound();
    if (row.version !== expectedVersion) {
      throw new DomainError(
        'CONFLICT',
        'BANNER_VERSION_CONFLICT',
        'Someone else changed this banner. Load it again.',
      );
    }
    return row;
  }

  private async views(rows: Row[]): Promise<BannerView[]> {
    const images = await this.files.publicFiles(
      'HOME_BANNER',
      rows.map((r) => r.imageFileId),
    );
    const stores = await this.stores.storeSummaries(
      rows.flatMap((r) => (r.storeId ? [r.storeId] : [])),
    );
    const types = await this.types.byCodes(
      rows.flatMap((r) => (r.storeTypeCode ? [r.storeTypeCode] : [])),
    );
    const marketId = rows[0]?.marketId;
    const offered = new Set(
      marketId && types.size > 0 ? (await this.types.offeredList(marketId)).map((t) => t.code) : [],
    );
    const link = (r: Row): BannerLinkView | null => {
      if (r.storeId) {
        const store = stores.get(r.storeId)!;
        return {
          type: 'STORE',
          storeId: store.id,
          storeTypeCode: null,
          name: store.name,
          nameAr: store.nameAr,
          available: store.status === 'ACTIVE',
        };
      }
      if (r.storeTypeCode) {
        const type = types.get(r.storeTypeCode)!;
        return {
          type: 'STORE_TYPE',
          storeId: null,
          storeTypeCode: type.code,
          name: type.name,
          nameAr: type.nameAr,
          available: offered.has(type.code),
        };
      }
      return null;
    };
    const now = new Date();
    return rows.map((r) => ({
      id: r.id,
      marketId: r.marketId,
      imageFileId: r.imageFileId,
      imageUrl: images.get(r.imageFileId)?.url ?? null,
      altAr: r.altAr,
      altEn: r.altEn,
      link: link(r),
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      position: r.position,
      enabled: r.enabled,
      state: bannerState(r, now),
      version: r.version,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  private async record(
    tx: TransactionClient,
    actor: BannerActor,
    action: string,
    bannerId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType: 'banner',
        resourceId: bannerId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

/** What the audit trail keeps of a banner. */
function facts(r: Row) {
  return {
    imageFileId: r.imageFileId,
    altAr: r.altAr,
    altEn: r.altEn,
    storeId: r.storeId,
    storeTypeCode: r.storeTypeCode,
    startsAt: r.startsAt.toISOString(),
    endsAt: r.endsAt.toISOString(),
    position: r.position,
    enabled: r.enabled,
  };
}

function sameLink(row: Row, link: BannerLinkInput | null): boolean {
  if (link === null) return row.storeId === null && row.storeTypeCode === null;
  return link.type === 'STORE'
    ? row.storeId === link.storeId
    : row.storeTypeCode === link.storeTypeCode;
}

function uniqueImage(error: unknown): never {
  if ((error as { code?: string }).code === 'P2002') throw imageInUse();
  throw error;
}
