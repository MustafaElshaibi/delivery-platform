import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { type AreaShape, ServiceAreaQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import {
  type CoverageMode,
  coverageIssues,
  hasCoverage,
  servingArea,
  type StoreCoverage,
} from '../domain/store-coverage.js';

/** A branch's coverage as Operations and the merchant see it, with area names. */
export interface StoreCoverageView extends StoreCoverage {
  storeId: string;
  cityId: string;
  areas: { id: string; name: string; active: boolean; kind: 'INCLUDE' | 'EXCLUDE' }[];
  /** False when the branch serves nobody (it cannot be opened). */
  servesAnyone: boolean;
}

export interface StoreCoverageMapView {
  storeId: string;
  cityId: string;
  location: { lat: number; lng: number };
  maxDistanceMeters: number | null;
  /** Largest first, so that drawing them in order keeps the small ones on top. */
  areas: { id: string; name: string; active: boolean; served: boolean; boundary: AreaShape }[];
}

export interface SetCoverageInput {
  mode: CoverageMode;
  includedAreaIds?: string[];
  excludedAreaIds?: string[];
  maxDistanceMeters?: number | null;
  reason: string;
}

const storeNotFound = () => new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'Branch not found.');

/**
 * Branch delivery coverage (T-GEO-008, DC-003). The one place that decides whether a branch
 * delivers to a point: browse, quote, checkout and order creation all ask here, so they agree.
 * Placed orders keep what was decided when they were priced; a later change does not move them.
 */
@Injectable()
export class StoreCoverageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: ServiceAreaQueries,
    private readonly audit: AuditLogService,
  ) {}

  private async load(
    storeIds: readonly string[],
    db: TransactionClient,
  ): Promise<
    Map<string, StoreCoverage & { cityId: string; location: { lat: number; lng: number } }>
  > {
    const rows = await db.store.findMany({
      where: { id: { in: [...storeIds] } },
      select: {
        id: true,
        cityId: true,
        latitude: true,
        longitude: true,
        coverageMode: true,
        maxDeliveryMeters: true,
        coverageAreas: { select: { serviceAreaId: true, kind: true } },
      },
    });
    return new Map(
      rows.map((s) => [
        s.id,
        {
          cityId: s.cityId,
          location: { lat: s.latitude, lng: s.longitude },
          mode: s.coverageMode,
          maxDistanceMeters: s.maxDeliveryMeters,
          includedAreaIds: s.coverageAreas
            .filter((a) => a.kind === 'INCLUDE')
            .map((a) => a.serviceAreaId),
          excludedAreaIds: s.coverageAreas
            .filter((a) => a.kind === 'EXCLUDE')
            .map((a) => a.serviceAreaId),
        },
      ]),
    );
  }

  /** The area through which the branch delivers to the point, or null when it does not. */
  async servingArea(
    storeId: string,
    point: { lat: number; lng: number },
    db: TransactionClient = this.prisma,
  ): Promise<{ areaId: string } | null> {
    const store = (await this.load([storeId], db)).get(storeId);
    if (!store) return null;
    const covering = await this.areas.areasAt(point, [store.cityId], db);
    const area = servingArea(store, store, point, covering);
    return area ? { areaId: area.areaId } : null;
  }

  /** Of these branches, the ones that deliver to the point, each with the area it does it by. */
  async servingStores(storeIds: readonly string[], point: { lat: number; lng: number }) {
    if (storeIds.length === 0) return new Map<string, string>();
    const stores = await this.load(storeIds, this.prisma);
    const cityIds = [...new Set([...stores.values()].map((s) => s.cityId))];
    const covering = await this.areas.areasAt(point, cityIds);
    return new Map(
      [...stores].flatMap(([id, s]) => {
        const area = servingArea(s, s, point, covering);
        return area ? [[id, area.areaId] as const] : [];
      }),
    );
  }

  /** Whether the branch serves anyone (opening a branch requires it). */
  async servesAnyone(storeId: string, db: TransactionClient = this.prisma): Promise<boolean> {
    const store = (await this.load([storeId], db)).get(storeId);
    return store ? hasCoverage(store) : false;
  }

  async view(storeId: string, db: TransactionClient = this.prisma): Promise<StoreCoverageView> {
    const store = (await this.load([storeId], db)).get(storeId);
    if (!store) throw storeNotFound();
    const kinds = new Map<string, 'INCLUDE' | 'EXCLUDE'>([
      ...store.includedAreaIds.map((id) => [id, 'INCLUDE'] as const),
      ...store.excludedAreaIds.map((id) => [id, 'EXCLUDE'] as const),
    ]);
    const areas = await this.areas.byIds([...kinds.keys()], db);
    return {
      storeId,
      cityId: store.cityId,
      mode: store.mode,
      includedAreaIds: store.includedAreaIds,
      excludedAreaIds: store.excludedAreaIds,
      maxDistanceMeters: store.maxDistanceMeters,
      areas: areas
        .map((a) => ({ id: a.id, name: a.name, active: a.active, kind: kinds.get(a.id)! }))
        .sort((x, y) => x.name.localeCompare(y.name)),
      servesAnyone: hasCoverage(store),
    };
  }

  /** The branch and its city's areas with their shapes, for a map of where it delivers. */
  async map(storeId: string): Promise<StoreCoverageMapView> {
    const store = (await this.load([storeId], this.prisma)).get(storeId);
    if (!store) throw storeNotFound();
    const areas = await this.areas.shapesInCities([store.cityId]);
    const chosen = new Set(
      store.mode === 'CITY_WIDE' ? store.excludedAreaIds : store.includedAreaIds,
    );
    return {
      storeId,
      cityId: store.cityId,
      location: store.location,
      maxDistanceMeters: store.maxDistanceMeters,
      areas: areas.map(({ id, name, active, boundary }) => ({
        id,
        name,
        active,
        boundary,
        served: active && chosen.has(id) === (store.mode === 'SELECTED_AREAS'),
      })),
    };
  }

  /**
   * Operations set a branch's coverage (replaces it as a whole), with a reason kept in the
   * audit log. Areas must belong to the branch's city; inactive areas may be chosen ahead of
   * their activation (they serve once active).
   */
  async set(
    storeId: string,
    input: SetCoverageInput,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<StoreCoverageView> {
    const coverage: StoreCoverage = {
      mode: input.mode,
      includedAreaIds: [...new Set(input.includedAreaIds ?? [])],
      excludedAreaIds: [...new Set(input.excludedAreaIds ?? [])],
      maxDistanceMeters: input.maxDistanceMeters ?? null,
    };
    const issues = coverageIssues({
      ...coverage,
      includedAreaIds: input.includedAreaIds ?? [],
      excludedAreaIds: input.excludedAreaIds ?? [],
    });
    if (issues.length > 0) {
      throw new DomainError(
        'INVALID_INPUT',
        'COVERAGE_INVALID',
        'The delivery coverage is not valid.',
        issues,
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const before = (await this.load([storeId], tx)).get(storeId);
      if (!before) throw storeNotFound();
      const ids = [...coverage.includedAreaIds, ...coverage.excludedAreaIds];
      const found = await this.areas.byIds(ids, tx);
      const wrong = ids.filter((id) => found.find((a) => a.id === id)?.cityId !== before.cityId);
      if (wrong.length > 0) {
        throw new DomainError(
          'RULE_VIOLATION',
          'COVERAGE_AREA_OUTSIDE_CITY',
          "Every area must be a service area of the branch's city.",
          wrong.map((id) => ({ field: 'areas', issue: id })),
        );
      }
      await tx.storeCoverageArea.deleteMany({ where: { storeId } });
      if (ids.length > 0) {
        await tx.storeCoverageArea.createMany({
          data: [
            ...coverage.includedAreaIds.map((id) => ({
              storeId,
              serviceAreaId: id,
              kind: 'INCLUDE' as const,
            })),
            ...coverage.excludedAreaIds.map((id) => ({
              storeId,
              serviceAreaId: id,
              kind: 'EXCLUDE' as const,
            })),
          ],
        });
      }
      await tx.store.update({
        where: { id: storeId },
        data: {
          coverageMode: coverage.mode,
          maxDeliveryMeters: coverage.maxDistanceMeters,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'merchant.store_coverage_changed',
          resourceType: 'store',
          resourceId: storeId,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            reason: input.reason.trim(),
            before: {
              mode: before.mode,
              includedAreaIds: before.includedAreaIds,
              excludedAreaIds: before.excludedAreaIds,
              maxDistanceMeters: before.maxDistanceMeters,
            },
            after: coverage,
          },
        },
        tx,
      );
      return this.view(storeId, tx);
    });
  }
}
