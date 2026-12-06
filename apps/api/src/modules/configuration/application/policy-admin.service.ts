import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import { CityQueries, GeoDirectory, MarketQueries, RegionQueries } from '../../geo/geo.public.js';
import {
  AccountQueries,
  assertRecentAuth,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { FileQueries } from '../../files/files.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  countrySubjectId,
  isPolicyKey,
  pickEffective,
  PLATFORM_SUBJECT,
  POLICIES,
  POLICY_KEYS,
  SCOPE_PRECEDENCE,
  type PolicyContext,
  type PolicyDefinition,
  type PolicyKey,
  type PolicyScope,
} from '../domain/policy-registry.js';
import { PolicyResolver } from './policy-resolver.js';

export interface PolicyCatalogueEntry {
  key: string;
  family: string;
  title: string;
  description: string;
  scopes: readonly PolicyScope[];
  permission: string;
  fields: PolicyDefinition<unknown>['fields'];
  defaultValue: unknown;
  appliesTo: string;
  editor?: string;
}

/** A policy as seen at one scope: what it inherits, its own override and the result. */
export interface PolicyScopeView {
  key: string;
  scope: PolicyScope;
  subjectId: string;
  /** Latest revision number at this subject (0 = never set); send it back as expectedRevision. */
  revision: number;
  override: unknown;
  inherited: { value: unknown; scope: PolicyScope | null; subjectId: string | null };
  effective: unknown;
  /** Currency of the subject's market, for money fields (null at platform scope). */
  currency: string | null;
  /** Minor-unit digits of that currency (D-003a; 0, 2 or 3). */
  currencyExponent: number | null;
  canEdit: boolean;
}

export interface PolicyRevisionView {
  revision: number;
  value: unknown;
  previousValue: unknown;
  reason: string;
  createdBy: string | null;
  /** Display name of who made the change (null for seeded defaults). */
  createdByName: string | null;
  createdAt: Date;
}

interface Subject {
  scope: PolicyScope;
  subjectId: string;
  ctx: PolicyContext;
  currency: string | null;
  exponent: number | null;
  column:
    | 'country_code'
    | 'market_id'
    | 'region_id'
    | 'city_id'
    | 'service_area_id'
    | 'merchant_id'
    | 'store_id'
    | 'courier_id'
    | null;
}

const unknownPolicy = () =>
  new DomainError('NOT_FOUND', 'POLICY_NOT_FOUND', 'There is no such policy.');
const scopeNotAllowed = (key: string, scope: string) =>
  new DomainError('INVALID_INPUT', 'POLICY_SCOPE_NOT_ALLOWED', 'This policy cannot be set here.', [
    { field: 'scope', issue: `${key} cannot be overridden at ${scope}` },
  ]);
const subjectNotFound = (scope: string) =>
  new DomainError(
    'NOT_FOUND',
    'POLICY_SUBJECT_NOT_FOUND',
    `This ${scope.toLowerCase()} does not exist.`,
  );
const conflict = () =>
  new DomainError(
    'CONFLICT',
    'POLICY_REVISION_CONFLICT',
    'Someone changed this policy meanwhile. Reload and try again.',
  );

/**
 * Admin side of business policies (DC-001, ADR-0012): catalogue, scoped views, changes and
 * history. Every change is a new revision (optimistic concurrency on the revision number),
 * validated against the registry, with a reason, and audited with the previous and new value.
 */
@Injectable()
export class PolicyAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: PolicyResolver,
    private readonly audit: AuditLogService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly merchants: MerchantQueries,
    private readonly deliveries: DeliveryService,
    private readonly accounts: AccountQueries,
    private readonly files: FileQueries,
    private readonly regions: RegionQueries,
    private readonly geo: GeoDirectory,
  ) {}

  catalogue(): PolicyCatalogueEntry[] {
    return POLICY_KEYS.map((key) => {
      const d = POLICIES[key] as PolicyDefinition<unknown>;
      return {
        key: d.key,
        family: d.family,
        title: d.title,
        description: d.description,
        scopes: d.scopes,
        permission: d.permission,
        fields: d.fields,
        defaultValue: d.defaultValue,
        appliesTo: d.appliesTo,
        ...(d.editor ? { editor: d.editor } : {}),
      };
    });
  }

  async view(
    principal: Principal,
    key: string,
    scope: PolicyScope,
    subjectId: string | undefined,
  ): Promise<PolicyScopeView> {
    const def = this.definition(key);
    const subject = await this.subject(def, scope, subjectId);
    return this.viewOf(principal, def, subject, this.prisma);
  }

  async history(key: string, scope: PolicyScope, subjectId: string | undefined) {
    const def = this.definition(key);
    const subject = await this.subject(def, scope, subjectId);
    const rows = await this.prisma.policyRevision.findMany({
      where: { key: def.key, scope: subject.scope, subjectId: subject.subjectId },
      orderBy: { revision: 'asc' },
    });
    const names = new Map<string, string>();
    for (const id of new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))) {
      names.set(id, (await this.accounts.contact(id))?.displayName ?? '');
    }
    const views: PolicyRevisionView[] = rows.map((r, i) => ({
      revision: r.revision,
      value: r.value,
      previousValue: i > 0 ? rows[i - 1]!.value : null,
      reason: r.reason,
      createdBy: r.createdBy,
      createdByName: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
      createdAt: r.createdAt,
    }));
    return views.reverse();
  }

  /** Sets (value) or removes (null) the override at one scope. Rollback = set an old value. */
  async change(
    actor: { principal: Principal; ctx: RequestContext },
    key: string,
    scope: PolicyScope,
    subjectId: string | undefined,
    input: { value: unknown; reason: string; expectedRevision: number },
  ): Promise<PolicyScopeView> {
    const def = this.definition(key);
    if (!actor.principal.permissions.has(def.permission as never)) {
      throw new DomainError(
        'FORBIDDEN',
        'FORBIDDEN',
        'You do not have permission to change this policy.',
      );
    }
    // Financial and retention policies need a fresh proof of identity (T-AUTH-020).
    if (def.permission === 'policies.finance.manage' || def.permission === 'retention.manage') {
      assertRecentAuth(actor.principal);
    }
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new DomainError(
        'INVALID_INPUT',
        'REASON_REQUIRED',
        'Enter a reason (at least 3 characters).',
      );
    }
    const subject = await this.subject(def, scope, subjectId);
    const value = input.value === null ? null : this.validate(def, input.value, subject);
    if (value !== null) await this.checkFiles(def, value);

    return this.prisma.$transaction(async (tx) => {
      const current = await tx.$queryRaw<{ revision: number }[]>`
        SELECT coalesce(max(revision), 0)::int AS revision FROM policy_revisions
         WHERE key = ${def.key} AND scope = ${subject.scope}::"PolicyScope"
           AND subject_id = ${subject.subjectId}::uuid`;
      if ((current[0]?.revision ?? 0) !== input.expectedRevision) throw conflict();
      const previous = await this.ownValue(tx, def.key, subject);
      if (value === null && previous === null) {
        // Nothing to remove: no empty revision is written.
        return this.viewOf(actor.principal, def, subject, tx);
      }
      try {
        await tx.$executeRaw`
          INSERT INTO policy_revisions
            (id, key, scope, subject_id, country_code, market_id, region_id, city_id,
             service_area_id, merchant_id, store_id, courier_id,
             revision, value, reason, created_by)
          VALUES (gen_random_uuid(), ${def.key}, ${subject.scope}::"PolicyScope",
                  ${subject.subjectId}::uuid,
                  ${subject.column === 'country_code' ? (subject.ctx.countryCode ?? null) : null},
                  ${subject.column === 'market_id' ? subject.subjectId : null}::uuid,
                  ${subject.column === 'region_id' ? subject.subjectId : null}::uuid,
                  ${subject.column === 'city_id' ? subject.subjectId : null}::uuid,
                  ${subject.column === 'service_area_id' ? subject.subjectId : null}::uuid,
                  ${subject.column === 'merchant_id' ? subject.subjectId : null}::uuid,
                  ${subject.column === 'store_id' ? subject.subjectId : null}::uuid,
                  ${subject.column === 'courier_id' ? subject.subjectId : null}::uuid,
                  ${input.expectedRevision + 1}, ${value === null ? null : JSON.stringify(value)}::jsonb,
                  ${reason}, ${actor.principal.userId}::uuid)`;
      } catch (error) {
        if (
          String((error as Error).message).includes(
            'policy_revisions_key_scope_subject_id_revision_key',
          )
        ) {
          throw conflict();
        }
        throw error;
      }
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: value === null ? 'policy.override_removed' : 'policy.changed',
          resourceType: 'policy',
          resourceId: null,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            key: def.key,
            scope: subject.scope,
            subjectId: subject.subjectId,
            revision: input.expectedRevision + 1,
            previous,
            value,
            reason,
          },
        },
        tx,
      );
      return this.viewOf(actor.principal, def, subject, tx);
    });
  }

  /** File fields must name READY public files of the field's purpose (session 28, ADR-0022). */
  private async checkFiles(def: PolicyDefinition<unknown>, value: unknown): Promise<void> {
    const fields = def.fields.filter((f) => f.kind === 'file' && f.filePurpose);
    if (fields.length === 0) return;
    const record = value as Record<string, string | null>;
    for (const field of fields) {
      const id = record[field.name];
      if (!id) continue;
      const found = await this.files.publicFiles(field.filePurpose!, [id]);
      if (!found.has(id)) {
        throw new DomainError(
          'INVALID_INPUT',
          'POLICY_FILE_INVALID',
          'Upload the image first; this file cannot be used here.',
          [{ field: field.name, issue: `a finished ${field.filePurpose} file` }],
        );
      }
    }
  }

  private definition(key: string): PolicyDefinition<unknown> {
    if (!isPolicyKey(key)) throw unknownPolicy();
    return POLICIES[key as PolicyKey] as PolicyDefinition<unknown>;
  }

  private validate(def: PolicyDefinition<unknown>, value: unknown, subject: Subject): unknown {
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) {
      throw new DomainError(
        'INVALID_INPUT',
        'POLICY_VALUE_INVALID',
        'Some values are not valid.',
        parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'value', issue: i.message })),
      );
    }
    // Money must be in the currency of the subject's market (D-004: no mixing of currencies).
    for (const field of def.fields.filter((f) => f.kind === 'money')) {
      const money = (parsed.data as Record<string, { currency: string }>)[field.name];
      if (money && money.currency !== subject.currency) {
        throw new DomainError(
          'INVALID_INPUT',
          'POLICY_CURRENCY_MISMATCH',
          'Use the market currency.',
          [
            {
              field: `${field.name}.currency`,
              issue: `expected ${subject.currency ?? 'a market scope'}`,
            },
          ],
        );
      }
    }
    return parsed.data;
  }

  /** The scope's subject, its parents (for inheritance) and its market currency. */
  private async subject(
    def: PolicyDefinition<unknown>,
    scope: PolicyScope,
    subjectId: string | undefined,
  ): Promise<Subject> {
    if (!def.scopes.includes(scope)) throw scopeNotAllowed(def.key, scope);
    if (scope === 'PLATFORM') {
      return {
        scope,
        subjectId: PLATFORM_SUBJECT,
        ctx: {},
        currency: null,
        exponent: null,
        column: null,
      };
    }
    if (!subjectId || !/^[0-9a-f-]{36}$/i.test(subjectId)) throw subjectNotFound(scope);
    const money = async (marketId: string | null) => {
      const m = marketId ? await this.markets.get(marketId) : null;
      return { currency: m?.currencyCode ?? null, exponent: m?.currencyExponent ?? null };
    };
    switch (scope) {
      case 'COUNTRY': {
        // The picker's id is the derived subject id of the country.
        const country = (await this.geo.countries()).find(
          (c) => countrySubjectId(c.code) === subjectId.toLowerCase(),
        );
        if (!country) throw subjectNotFound(scope);
        return {
          scope,
          subjectId: countrySubjectId(country.code),
          ctx: { countryCode: country.code },
          currency: null,
          exponent: null,
          column: 'country_code',
        };
      }
      case 'REGION': {
        const region = await this.regions.get(subjectId);
        if (!region) throw subjectNotFound(scope);
        return {
          scope,
          subjectId,
          ctx: { regionId: region.id, countryCode: region.countryCode },
          currency: null,
          exponent: null,
          column: 'region_id',
        };
      }
      case 'SERVICE_AREA': {
        const area = await this.geo.serviceArea(subjectId);
        const city = area ? await this.cities.get(area.cityId) : null;
        if (!area || !city) throw subjectNotFound(scope);
        return {
          scope,
          subjectId,
          ctx: { serviceAreaId: area.id, cityId: city.id, marketId: city.marketId },
          ...(await money(city.marketId)),
          column: 'service_area_id',
        };
      }
      case 'MERCHANT': {
        const marketId = await this.merchants.merchantMarket(subjectId);
        if (!marketId) throw subjectNotFound(scope);
        return {
          scope,
          subjectId,
          ctx: { merchantId: subjectId, marketId },
          ...(await money(marketId)),
          column: 'merchant_id',
        };
      }
      case 'MARKET': {
        const m = await this.markets.get(subjectId);
        if (!m) throw subjectNotFound(scope);
        return {
          scope,
          subjectId,
          ctx: { marketId: m.id },
          currency: m.currencyCode,
          exponent: m.currencyExponent,
          column: 'market_id',
        };
      }
      case 'CITY': {
        const c = await this.cities.get(subjectId);
        if (!c) throw subjectNotFound(scope);
        return {
          scope,
          subjectId,
          ctx: { cityId: c.id, marketId: c.marketId },
          ...(await money(c.marketId)),
          column: 'city_id',
        };
      }
      case 'STORE': {
        const st = await this.merchants.storeContext(subjectId);
        if (!st) throw subjectNotFound(scope);
        return {
          scope,
          subjectId,
          ctx: {
            storeId: st.storeId,
            merchantId: st.merchantId,
            cityId: st.cityId,
            marketId: st.marketId,
          },
          ...(await money(st.marketId)),
          column: 'store_id',
        };
      }
      case 'COURIER': {
        const marketId = await this.deliveries.courierMarket(subjectId);
        if (!marketId) throw subjectNotFound(scope);
        return {
          scope,
          subjectId,
          ctx: { courierId: subjectId, marketId },
          ...(await money(marketId)),
          column: 'courier_id',
        };
      }
    }
  }

  /** Subjects staff can pick for a scope (couriers are chosen by id from the courier screens). */
  async subjects(
    scope: PolicyScope,
  ): Promise<{ id: string; label: string; marketId: string | null }[]> {
    switch (scope) {
      case 'COUNTRY':
        return (await this.geo.countries()).map((c) => ({
          id: countrySubjectId(c.code),
          label: `${c.nameEn} (${c.code})`,
          marketId: null,
        }));
      case 'REGION':
        return (await this.regions.list()).map((r) => ({
          id: r.id,
          label: `${r.nameEn} (${r.countryCode}-${r.code})`,
          marketId: null,
        }));
      case 'SERVICE_AREA':
        return (await this.geo.serviceAreas()).map((a) => ({
          id: a.id,
          label: `${a.cityName} · ${a.name}`,
          marketId: a.marketId,
        }));
      case 'MERCHANT':
        return (await this.merchants.merchantDirectory()).map((m) => ({
          id: m.id,
          label: m.name,
          marketId: m.marketId,
        }));
      case 'MARKET':
        return (await this.markets.list()).map((m) => ({
          id: m.id,
          label: `${m.name} (${m.code}, ${m.currencyCode})`,
          marketId: m.id,
        }));
      case 'CITY':
        return (await this.cities.list()).map((c) => ({
          id: c.id,
          label: `${c.nameEn} (${c.code})`,
          marketId: c.marketId,
        }));
      case 'STORE':
        return (await this.merchants.storeDirectory()).map((st) => ({
          id: st.id,
          label: `${st.merchantName} · ${st.name}`,
          marketId: st.marketId,
        }));
      default:
        return [];
    }
  }

  private async ownValue(db: TransactionClient, key: string, subject: Subject): Promise<unknown> {
    const latest = await this.resolver.latest(key, [subject.scope], subject.ctx, db);
    return latest.find((r) => r.scope === subject.scope)?.value ?? null;
  }

  private async viewOf(
    principal: Principal,
    def: PolicyDefinition<unknown>,
    subject: Subject,
    db: TransactionClient,
  ): Promise<PolicyScopeView> {
    const ctx = await this.resolver.expand(def.scopes, subject.ctx, db);
    const latest = await this.resolver.latest(def.key, def.scopes, ctx, db);
    const own = latest.find((r) => r.scope === subject.scope && r.subjectId === subject.subjectId);
    // Inherited: what applies here without this subject's own override (only less specific scopes).
    // SCOPE_PRECEDENCE is most specific first, so parents come after this scope.
    const rank = (s: PolicyScope) => SCOPE_PRECEDENCE.indexOf(s);
    const parents = def.scopes.filter((s) => rank(s) > rank(subject.scope));
    const inheritedHit = pickEffective(parents, latest);
    const inheritedValue = inheritedHit ? inheritedHit.value : def.defaultValue;
    const rev = await db.$queryRaw<{ revision: number }[]>`
      SELECT coalesce(max(revision), 0)::int AS revision FROM policy_revisions
       WHERE key = ${def.key} AND scope = ${subject.scope}::"PolicyScope"
         AND subject_id = ${subject.subjectId}::uuid`;
    const override = own?.value ?? null;
    return {
      key: def.key,
      scope: subject.scope,
      subjectId: subject.subjectId,
      revision: rev[0]?.revision ?? 0,
      override,
      inherited: {
        value: inheritedValue,
        scope: inheritedHit?.scope ?? null,
        subjectId: inheritedHit?.subjectId ?? null,
      },
      effective: override ?? inheritedValue,
      currency: subject.currency,
      currencyExponent: subject.exponent,
      canEdit: principal.permissions.has(def.permission as never),
    };
  }
}
