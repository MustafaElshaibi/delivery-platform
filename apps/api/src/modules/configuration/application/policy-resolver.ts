import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { CityQueries, MarketQueries, RegionQueries } from '../../geo/geo.public.js';
import {
  pickEffective,
  POLICIES,
  type PolicyContext,
  type PolicyKey,
  type PolicyScope,
  type PolicyValue,
  SCOPE_PRECEDENCE,
  type ScopedValue,
  subjectIn,
} from '../domain/policy-registry.js';

export interface ResolvedPolicy<K extends PolicyKey> {
  value: PolicyValue<K> | null;
  /** Where the value comes from; null = the registry default (no revision exists). */
  source: { scope: PolicyScope; subjectId: string } | null;
}

interface Subject {
  scope: PolicyScope;
  subjectId: string;
}

export interface PolicyRevisionAt<K extends PolicyKey> {
  revisionId: string;
  rank: number;
  revision: number;
  effectiveAt: Date;
  /** Null = the override was removed. */
  value: PolicyValue<K> | null;
}

/**
 * Effective business policies (ADR-0012). One indexed query per call, no cache: PostgreSQL is
 * the only source, and a caller that passes its transaction reads the policy consistently with
 * its own locks (the cash limit is read inside the locked acceptance transaction).
 *
 * Scheduled changes (T-CONFIG-004) need no job: per subject, the revision that took effect last
 * wins (effective_from, or created_at for an immediate change; then the revision number), among
 * those not cancelled and not later than now. The boundary is inclusive and the clock is the
 * database's (`now()`: one instant for a whole transaction).
 */
@Injectable()
export class PolicyResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly regions: RegionQueries,
  ) {}

  /**
   * Adds the geographic parents a caller does not know: the region of the city, and the country
   * of the market (or else of the region). Only looked up when the policy allows that scope.
   */
  async expand(
    scopes: readonly PolicyScope[],
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<PolicyContext> {
    const out = { ...ctx };
    const needCountry = scopes.includes('COUNTRY') && !out.countryCode;
    if (!out.regionId && out.cityId && (scopes.includes('REGION') || needCountry)) {
      out.regionId = (await this.cities.get(out.cityId, db))?.regionId ?? null;
    }
    if (needCountry && out.marketId) {
      out.countryCode = (await this.markets.get(out.marketId, db))?.countryCode ?? null;
    }
    if (needCountry && !out.countryCode && out.regionId) {
      out.countryCode = (await this.regions.get(out.regionId, db))?.countryCode ?? null;
    }
    return out;
  }

  /** The effective value, or the registry default; null only when neither exists. */
  async get<K extends PolicyKey>(
    key: K,
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<PolicyValue<K> | null> {
    return (await this.resolve(key, ctx, db)).value;
  }

  /** Like get, for policies that always have a default (throws if one is missing). */
  async require<K extends PolicyKey>(
    key: K,
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<PolicyValue<K>> {
    const value = await this.get(key, ctx, db);
    if (value === null) throw new Error(`policy ${key} has no value and no default`);
    return value;
  }

  async resolve<K extends PolicyKey>(
    key: K,
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
    at?: Date,
  ): Promise<ResolvedPolicy<K>> {
    const def = POLICIES[key];
    const latest = await this.latest(
      key,
      def.scopes,
      await this.expand(def.scopes, ctx, db),
      db,
      at,
    );
    return this.effectiveValue(key, latest);
  }

  /**
   * resolve for many contexts at one instant with a single query, in the order given. Contexts
   * are taken as given: the caller supplies the geographic parents (no lookup per context).
   */
  async resolveMany<K extends PolicyKey>(
    key: K,
    contexts: readonly PolicyContext[],
    db: TransactionClient = this.prisma,
  ): Promise<ResolvedPolicy<K>[]> {
    const def = POLICIES[key];
    const wanted = contexts.map((ctx) => this.subjects(def.scopes, ctx));
    const distinct = new Map(wanted.flat().map((p) => [`${p.scope} ${p.subjectId}`, p]));
    const latest = await this.latestOf(key, [...distinct.values()], db);
    return wanted.map((pairs) =>
      this.effectiveValue(
        key,
        latest.filter((r) => pairs.some((p) => p.scope === r.scope && p.subjectId === r.subjectId)),
      ),
    );
  }

  private effectiveValue<K extends PolicyKey>(
    key: K,
    latest: readonly ScopedValue[],
  ): ResolvedPolicy<K> {
    const def = POLICIES[key];
    const hit = pickEffective(def.scopes, latest);
    if (!hit) {
      return { value: def.defaultValue as PolicyValue<K> | null, source: null };
    }
    // Writes are validated; parsing again guards against hand-edited rows.
    const parsed = (def.schema as { parse: (v: unknown) => unknown }).parse(hit.value);
    return {
      value: parsed as PolicyValue<K>,
      source: { scope: hit.scope, subjectId: hit.subjectId },
    };
  }

  /**
   * Every revision (past and scheduled, cancelled ones excluded) that can apply to this context,
   * for callers that must know which value was in force at each instant. `rank` grows with
   * specificity; `effectiveAt` is when the revision takes effect.
   */
  async timeline<K extends PolicyKey>(
    key: K,
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<PolicyRevisionAt<K>[]> {
    const def = POLICIES[key];
    const expanded = await this.expand(def.scopes, ctx, db);
    const pairs = def.scopes
      .map((scope) => ({ scope, subjectId: subjectIn(scope, expanded) }))
      .filter((p): p is { scope: PolicyScope; subjectId: string } => p.subjectId !== undefined);
    if (pairs.length === 0) return [];
    const scopeList = pairs.map((p) => p.scope);
    const subjectList = pairs.map((p) => p.subjectId);
    const rows = await db.$queryRaw<
      {
        revisionId: string;
        scope: PolicyScope;
        revision: number;
        effectiveAt: Date;
        value: unknown;
      }[]
    >`
      SELECT r.id::text AS "revisionId", r.scope::text AS scope, r.revision,
             coalesce(r.effective_from, r.created_at) AS "effectiveAt", r.value
        FROM policy_revisions r
        JOIN unnest(${scopeList}::text[], ${subjectList}::uuid[]) AS want(scope, subject_id)
          ON want.scope = r.scope::text AND want.subject_id = r.subject_id
       WHERE r.key = ${key}
         AND r.cancels_revision IS NULL
         AND NOT EXISTS (
               SELECT 1 FROM policy_revisions c
                WHERE c.key = r.key AND c.scope = r.scope AND c.subject_id = r.subject_id
                  AND c.cancels_revision = r.revision)`;
    const schema = def.schema as { parse: (v: unknown) => unknown };
    return rows.map((r) => ({
      revisionId: r.revisionId,
      rank: SCOPE_PRECEDENCE.length - SCOPE_PRECEDENCE.indexOf(r.scope),
      revision: r.revision,
      effectiveAt: r.effectiveAt,
      value: r.value === null ? null : (schema.parse(r.value) as PolicyValue<K>),
    }));
  }

  /**
   * The revision in effect per subject named by the context, for the allowed scopes. `at` moves
   * the instant scheduled changes are judged at (default: the database's now).
   */
  async latest(
    key: string,
    scopes: readonly PolicyScope[],
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
    at?: Date,
  ): Promise<ScopedValue[]> {
    return this.latestOf(key, this.subjects(scopes, ctx), db, at);
  }

  private subjects(scopes: readonly PolicyScope[], ctx: PolicyContext): Subject[] {
    return scopes
      .map((scope) => ({ scope, subjectId: subjectIn(scope, ctx) }))
      .filter((p): p is Subject => p.subjectId !== undefined);
  }

  private async latestOf(
    key: string,
    pairs: readonly Subject[],
    db: TransactionClient,
    at?: Date,
  ): Promise<ScopedValue[]> {
    if (pairs.length === 0) return [];
    const scopeList = pairs.map((p) => p.scope);
    const subjectList = pairs.map((p) => p.subjectId);
    return db.$queryRaw<ScopedValue[]>`
      SELECT DISTINCT ON (r.scope, r.subject_id)
             r.scope::text AS scope, r.subject_id AS "subjectId", r.value
        FROM policy_revisions r
        JOIN unnest(${scopeList}::text[], ${subjectList}::uuid[]) AS want(scope, subject_id)
          ON want.scope = r.scope::text AND want.subject_id = r.subject_id
       WHERE r.key = ${key}
         AND r.cancels_revision IS NULL
         AND (r.effective_from IS NULL
              OR r.effective_from <= coalesce(${at ?? null}::timestamptz, now()))
         AND NOT EXISTS (
               SELECT 1 FROM policy_revisions c
                WHERE c.key = r.key AND c.scope = r.scope AND c.subject_id = r.subject_id
                  AND c.cancels_revision = r.revision)
       ORDER BY r.scope, r.subject_id,
                coalesce(r.effective_from, r.created_at) DESC, r.revision DESC`;
  }
}
