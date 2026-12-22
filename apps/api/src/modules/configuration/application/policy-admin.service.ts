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
  schedulable: boolean;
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
  /** Pending scheduled changes at this subject, soonest first. */
  upcoming: UpcomingPolicyChange[];
}

export interface UpcomingPolicyChange {
  revision: number;
  /** null: the override ends then. */
  value: unknown;
  effectiveFrom: Date;
  reason: string;
  createdByName: string | null;
}

export type PolicyRevisionStatus =
  'CURRENT' | 'SUPERSEDED' | 'SCHEDULED' | 'CANCELLED' | 'CANCELLATION';

export interface PolicyRevisionView {
  status: PolicyRevisionStatus;
  /** Set for scheduled changes only. */
  effectiveFrom: Date | null;
  /** Set for cancellations only: the revision they cancel. */
  cancelsRevision: number | null;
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

const notSchedulable = () =>
  new DomainError(
    'INVALID_INPUT',
    'POLICY_NOT_SCHEDULABLE',
    'This policy cannot be scheduled; change it directly.',
  );
const alreadyEffective = () =>
  new DomainError(
    'CONFLICT',
    'POLICY_SCHEDULE_ALREADY_EFFECTIVE',
    'This change has already taken effect.',
  );

/** Policies changed with one of these permissions need step-up. */
const STEP_UP_PERMISSIONS: ReadonlySet<string> = new Set([
  'policies.finance.manage',
  'retention.manage',
  'payments.providers.manage',
]);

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
        schedulable: d.schedulable ?? false,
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
    const names = await this.authorNames(rows);
    const now = await this.databaseNow(this.prisma);
    const cancelled = new Set(rows.map((r) => r.cancelsRevision));
    const effectiveAt = (r: (typeof rows)[number]) => (r.effectiveFrom ?? r.createdAt).getTime();
    // The order values take (or took) effect in: what each one replaced is the one before it.
    const timeline = rows
      .filter((r) => r.cancelsRevision === null && !cancelled.has(r.revision))
      .sort((a, b) => effectiveAt(a) - effectiveAt(b) || a.revision - b.revision);
    const pending = (r: (typeof rows)[number]) => !!r.effectiveFrom && r.effectiveFrom > now;
    const current = timeline.filter((r) => !pending(r)).at(-1);
    const views: PolicyRevisionView[] = rows.map((r) => {
      const i = timeline.indexOf(r);
      return {
        revision: r.revision,
        status:
          r.cancelsRevision !== null
            ? 'CANCELLATION'
            : cancelled.has(r.revision)
              ? 'CANCELLED'
              : pending(r)
                ? 'SCHEDULED'
                : r === current
                  ? 'CURRENT'
                  : 'SUPERSEDED',
        effectiveFrom: r.effectiveFrom,
        cancelsRevision: r.cancelsRevision,
        value: r.value,
        previousValue: i > 0 ? timeline[i - 1]!.value : null,
        reason: r.reason,
        createdBy: r.createdBy,
        createdByName: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
        createdAt: r.createdAt,
      };
    });
    return views.reverse();
  }

  /**
   * Sets (value) or removes (null) the override at one scope, now or from `effectiveFrom`.
   * Rollback = set an old value.
   */
  async change(
    actor: { principal: Principal; ctx: RequestContext },
    key: string,
    scope: PolicyScope,
    subjectId: string | undefined,
    input: { value: unknown; reason: string; expectedRevision: number; effectiveFrom?: Date },
  ): Promise<PolicyScopeView> {
    const def = this.definition(key);
    this.authorize(actor.principal, def);
    const reason = this.reason(input.reason);
    const effectiveFrom = input.effectiveFrom ?? null;
    if (effectiveFrom && !def.schedulable) throw notSchedulable();
    const subject = await this.subject(def, scope, subjectId);
    const value = input.value === null ? null : this.validate(def, input.value, subject);
    if (value !== null) await this.checkFiles(def, value);

    return this.prisma.$transaction(async (tx) => {
      if ((await this.lastRevision(tx, def.key, subject)) !== input.expectedRevision) {
        throw conflict();
      }
      if (effectiveFrom && effectiveFrom <= (await this.databaseNow(tx))) {
        throw new DomainError(
          'INVALID_INPUT',
          'POLICY_EFFECTIVE_DATE_INVALID',
          'Choose a time in the future.',
          [{ field: 'effectiveFrom', issue: 'must be in the future' }],
        );
      }
      const previous = await this.ownValue(tx, def.key, subject);
      if (value === null && previous === null && !effectiveFrom) {
        // Nothing to remove: no empty revision is written.
        return this.viewOf(actor.principal, def, subject, tx);
      }
      const revision = input.expectedRevision + 1;
      await this.append(tx, def.key, subject, {
        revision,
        value,
        reason,
        createdBy: actor.principal.userId,
        effectiveFrom,
        cancelsRevision: null,
      });
      await this.record(tx, actor, {
        action: effectiveFrom
          ? 'policy.scheduled'
          : value === null
            ? 'policy.override_removed'
            : 'policy.changed',
        metadata: {
          key: def.key,
          scope: subject.scope,
          subjectId: subject.subjectId,
          revision,
          previous,
          value,
          reason,
          ...(effectiveFrom ? { effectiveFrom: effectiveFrom.toISOString() } : {}),
        },
      });
      return this.viewOf(actor.principal, def, subject, tx);
    });
  }

  /** Cancels a scheduled change before it takes effect: a new revision, never an edit. */
  async cancelScheduled(
    actor: { principal: Principal; ctx: RequestContext },
    key: string,
    scope: PolicyScope,
    subjectId: string | undefined,
    target: number,
    input: { reason: string; expectedRevision: number },
  ): Promise<PolicyScopeView> {
    const def = this.definition(key);
    this.authorize(actor.principal, def);
    const reason = this.reason(input.reason);
    const subject = await this.subject(def, scope, subjectId);

    return this.prisma.$transaction(async (tx) => {
      if ((await this.lastRevision(tx, def.key, subject)) !== input.expectedRevision) {
        throw conflict();
      }
      const where = { key: def.key, scope: subject.scope, subjectId: subject.subjectId };
      const row = await tx.policyRevision.findFirst({ where: { ...where, revision: target } });
      if (!row?.effectiveFrom) {
        throw new DomainError(
          'NOT_FOUND',
          'POLICY_SCHEDULE_NOT_FOUND',
          'There is no such scheduled change.',
        );
      }
      if (await tx.policyRevision.findFirst({ where: { ...where, cancelsRevision: target } })) {
        throw new DomainError(
          'CONFLICT',
          'POLICY_SCHEDULE_ALREADY_CANCELLED',
          'This change was already cancelled.',
        );
      }
      if (row.effectiveFrom <= (await this.databaseNow(tx))) throw alreadyEffective();
      const revision = input.expectedRevision + 1;
      await this.append(tx, def.key, subject, {
        revision,
        value: null,
        reason,
        createdBy: actor.principal.userId,
        effectiveFrom: null,
        cancelsRevision: target,
      });
      await this.record(tx, actor, {
        action: 'policy.schedule_cancelled',
        metadata: {
          key: def.key,
          scope: subject.scope,
          subjectId: subject.subjectId,
          revision,
          cancelledRevision: target,
          value: row.value,
          effectiveFrom: row.effectiveFrom.toISOString(),
          reason,
        },
      });
      return this.viewOf(actor.principal, def, subject, tx);
    });
  }

  /**
   * The policy's own permission, and for financial, retention and payment provider ones a fresh
   * proof of identity (T-AUTH-018/020, ADR-0027).
   */
  private authorize(principal: Principal, def: PolicyDefinition<unknown>): void {
    if (!principal.permissions.has(def.permission as never)) {
      throw new DomainError(
        'FORBIDDEN',
        'FORBIDDEN',
        'You do not have permission to change this policy.',
      );
    }
    if (STEP_UP_PERMISSIONS.has(def.permission)) assertRecentAuth(principal);
  }

  private reason(raw: string): string {
    const reason = raw.trim();
    if (reason.length < 3) {
      throw new DomainError(
        'INVALID_INPUT',
        'REASON_REQUIRED',
        'Enter a reason (at least 3 characters).',
      );
    }
    return reason;
  }

  /** Highest revision number at a subject, scheduled and cancellation rows included. */
  private async lastRevision(
    db: TransactionClient,
    key: string,
    subject: Subject,
  ): Promise<number> {
    const rows = await db.$queryRaw<{ revision: number }[]>`
      SELECT coalesce(max(revision), 0)::int AS revision FROM policy_revisions
       WHERE key = ${key} AND scope = ${subject.scope}::"PolicyScope"
         AND subject_id = ${subject.subjectId}::uuid`;
    return rows[0]?.revision ?? 0;
  }

  /** The clock scheduled changes are judged by: the database's. */
  private async databaseNow(db: TransactionClient): Promise<Date> {
    const rows = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return rows[0]!.now;
  }

  private async append(
    tx: TransactionClient,
    key: string,
    subject: Subject,
    row: {
      revision: number;
      value: unknown;
      reason: string;
      createdBy: string;
      effectiveFrom: Date | null;
      cancelsRevision: number | null;
    },
  ): Promise<void> {
    try {
      await tx.$executeRaw`
        INSERT INTO policy_revisions
          (id, key, scope, subject_id, country_code, market_id, region_id, city_id,
           service_area_id, merchant_id, store_id, courier_id,
           revision, value, reason, created_by, effective_from, cancels_revision)
        VALUES (gen_random_uuid(), ${key}, ${subject.scope}::"PolicyScope",
                ${subject.subjectId}::uuid,
                ${subject.column === 'country_code' ? (subject.ctx.countryCode ?? null) : null},
                ${subject.column === 'market_id' ? subject.subjectId : null}::uuid,
                ${subject.column === 'region_id' ? subject.subjectId : null}::uuid,
                ${subject.column === 'city_id' ? subject.subjectId : null}::uuid,
                ${subject.column === 'service_area_id' ? subject.subjectId : null}::uuid,
                ${subject.column === 'merchant_id' ? subject.subjectId : null}::uuid,
                ${subject.column === 'store_id' ? subject.subjectId : null}::uuid,
                ${subject.column === 'courier_id' ? subject.subjectId : null}::uuid,
                ${row.revision}, ${row.value === null ? null : JSON.stringify(row.value)}::jsonb,
                ${row.reason}, ${row.createdBy}::uuid,
                ${row.effectiveFrom}::timestamptz, ${row.cancelsRevision}::int)`;
    } catch (error) {
      const message = String((error as Error).message);
      if (
        message.includes('policy_revisions_key_scope_subject_id_revision_key') ||
        message.includes('policy_revisions_key_scope_subject_id_cancels_revision_key')
      ) {
        throw conflict();
      }
      // The change took effect between the check above and the insert.
      if (message.includes('policy_revisions_cancel_pending_only')) throw alreadyEffective();
      throw error;
    }
  }

  private async record(
    tx: TransactionClient,
    actor: { principal: Principal; ctx: RequestContext },
    entry: { action: string; metadata: Record<string, unknown> },
  ): Promise<void> {
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: entry.action,
        resourceType: 'policy',
        resourceId: null,
        requestId: actor.ctx.requestId ?? null,
        metadata: entry.metadata as never,
      },
      tx,
    );
  }

  private async authorNames(rows: { createdBy: string | null }[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const id of new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))) {
      names.set(id, (await this.accounts.contact(id))?.displayName ?? '');
    }
    return names;
  }

  private async upcoming(
    db: TransactionClient,
    key: string,
    subject: Subject,
  ): Promise<UpcomingPolicyChange[]> {
    const where = { key, scope: subject.scope, subjectId: subject.subjectId };
    const now = await this.databaseNow(db);
    const cancelled = await db.policyRevision.findMany({
      where: { ...where, cancelsRevision: { not: null } },
      select: { cancelsRevision: true },
    });
    const rows = await db.policyRevision.findMany({
      where: {
        ...where,
        effectiveFrom: { gt: now },
        revision: { notIn: cancelled.map((c) => c.cancelsRevision!) },
      },
      orderBy: [{ effectiveFrom: 'asc' }, { revision: 'asc' }],
    });
    const names = await this.authorNames(rows);
    return rows.map((r) => ({
      revision: r.revision,
      value: r.value,
      effectiveFrom: r.effectiveFrom!,
      reason: r.reason,
      createdByName: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
    }));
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

  /**
   * Subjects staff can pick for a scope (couriers are chosen by id from the courier screens).
   * A market also carries its currency and minor-unit digits, so a console showing amounts needs
   * no further request per market.
   */
  async subjects(scope: PolicyScope): Promise<
    {
      id: string;
      label: string;
      marketId: string | null;
      currency: string | null;
      currencyExponent: number | null;
    }[]
  > {
    if (scope === 'MARKET') {
      return (await this.markets.listWithCurrency()).map((m) => ({
        id: m.id,
        label: `${m.name} (${m.code}, ${m.currencyCode})`,
        marketId: m.id,
        currency: m.currencyCode,
        currencyExponent: m.currencyExponent,
      }));
    }
    return (await this.otherSubjects(scope)).map((s) => ({
      ...s,
      currency: null,
      currencyExponent: null,
    }));
  }

  private async otherSubjects(
    scope: Exclude<PolicyScope, 'MARKET'>,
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
    const override = own?.value ?? null;
    return {
      key: def.key,
      scope: subject.scope,
      subjectId: subject.subjectId,
      revision: await this.lastRevision(db, def.key, subject),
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
      upcoming: def.schedulable ? await this.upcoming(db, def.key, subject) : [],
    };
  }
}
