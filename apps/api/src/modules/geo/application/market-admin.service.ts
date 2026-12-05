import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { Permission, type Principal, type RequestContext } from '../../identity/identity.public.js';
import { assertActivationAllowed } from '../domain/activation.js';
import { cleanName, validateCityCode } from '../domain/geo-rules.js';
import type { GeoStatusValue } from './geo-admin.service.js';
import { MarketReadiness, type ReadinessItem } from './market-readiness.js';
import { type AppLanguage, assertMarketLanguages } from '../domain/market-languages.js';

/**
 * Markets = operating markets / settlement regimes (D-004). Two markets may use the same ISO
 * currency (YER) and are still settled separately; every financial row carries its market.
 * Cash rounding (D-003a) is a market setting; orders snapshot it, so changing it only affects
 * future orders.
 */
export interface MarketView {
  id: string;
  code: string;
  name: string;
  currencyCode: string;
  currencyExponent: number;
  /** Country of the settlement regime (D-004); null only for markets created before countries. */
  countryCode: string | null;
  /** Decimal string of minor units (API money convention). */
  cashRoundingMinor: string;
  languages: string[];
  defaultLanguage: string;
  status: GeoStatusValue;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMarketInput {
  code: string;
  name: string;
  currencyCode: string;
  countryCode: string;
  cashRoundingMinor: string;
  status?: GeoStatusValue;
}
/** The country can be set once, for markets created before countries existed. */
export type UpdateMarketInput = Partial<
  Pick<CreateMarketInput, 'name' | 'cashRoundingMinor' | 'status' | 'countryCode'>
> & { reason?: string; languages?: AppLanguage[]; defaultLanguage?: AppLanguage };

const MAX_CASH_ROUNDING_MINOR = 1_000_000n;

function parseRounding(value: string): bigint {
  if (!/^[0-9]{1,7}$/.test(value)) throw invalidRounding();
  const n = BigInt(value);
  if (n < 1n || n > MAX_CASH_ROUNDING_MINOR) throw invalidRounding();
  return n;
}
const invalidRounding = () =>
  new DomainError('INVALID_INPUT', 'INVALID_CASH_ROUNDING', 'Cash rounding is not valid.', [
    { field: 'cashRoundingMinor', issue: 'whole number of minor units, 1–1000000' },
  ]);

type MarketRow = {
  id: string;
  code: string;
  name: string;
  currencyCode: string;
  countryCode: string | null;
  cashRoundingMinor: bigint;
  languages: string[];
  defaultLanguage: string;
  status: GeoStatusValue;
  createdAt: Date;
  updatedAt: Date;
  currency: { exponent: number };
};

const toView = (m: MarketRow): MarketView => ({
  id: m.id,
  code: m.code,
  name: m.name,
  currencyCode: m.currencyCode,
  currencyExponent: m.currency.exponent,
  countryCode: m.countryCode,
  cashRoundingMinor: m.cashRoundingMinor.toString(),
  languages: m.languages,
  defaultLanguage: m.defaultLanguage,
  status: m.status,
  createdAt: m.createdAt,
  updatedAt: m.updatedAt,
});

@Injectable()
export class MarketAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly readiness: MarketReadiness,
  ) {}

  /** What the market still needs before it can be activated (empty `missing` = ready). */
  async readinessOf(marketId: string): Promise<{ ready: boolean; items: ReadinessItem[] }> {
    if (!(await this.prisma.market.findUnique({ where: { id: marketId } }))) {
      throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    }
    const items = await this.readiness.assess(marketId, this.prisma);
    return { ready: items.every((i) => i.ok), items };
  }

  private async knownCountry(value: string): Promise<string> {
    const code = value.trim().toUpperCase();
    const country = /^[A-Z]{2}$/.test(code)
      ? await this.prisma.country.findUnique({ where: { code } })
      : null;
    if (!country) {
      throw new DomainError('NOT_FOUND', 'COUNTRY_NOT_FOUND', 'This country does not exist.', [
        { field: 'countryCode', issue: 'ISO 3166-1 code of a configured country' },
      ]);
    }
    return code;
  }

  async list(): Promise<MarketView[]> {
    const rows = await this.prisma.market.findMany({
      orderBy: { code: 'asc' },
      include: { currency: { select: { exponent: true } } },
    });
    return rows.map(toView);
  }

  async create(
    actor: Principal,
    input: CreateMarketInput,
    ctx: RequestContext,
  ): Promise<MarketView> {
    const code = validateCityCode(input.code);
    const name = cleanName(input.name, 'name');
    const cashRoundingMinor = parseRounding(input.cashRoundingMinor);
    const currencyCode = input.currencyCode.toUpperCase();
    const currency = await this.prisma.currency.findUnique({ where: { code: currencyCode } });
    if (!currency) {
      throw new DomainError(
        'INVALID_INPUT',
        'UNSUPPORTED_CURRENCY',
        'This currency is not supported.',
        [{ field: 'currencyCode', issue: 'unknown ISO 4217 code' }],
      );
    }
    const countryCode = await this.knownCountry(input.countryCode);
    if ((input.status ?? 'INACTIVE') === 'ACTIVE') {
      throw new DomainError(
        'CONFLICT',
        'MARKET_NOT_READY',
        'Create the market inactive, configure it, then activate it.',
      );
    }
    const taken = () =>
      new DomainError('CONFLICT', 'MARKET_CODE_TAKEN', 'A market with this code already exists.');
    if (await this.prisma.market.findUnique({ where: { code } })) throw taken();
    const row = await this.prisma
      .$transaction(async (tx) => {
        const market = await tx.market.create({
          data: { code, name, currencyCode, countryCode, cashRoundingMinor, status: 'INACTIVE' },
          include: { currency: { select: { exponent: true } } },
        });
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: actor.userId,
            action: 'geo.market_created',
            resourceType: 'market',
            resourceId: market.id,
            requestId: ctx.requestId ?? null,
            metadata: {
              code,
              currencyCode,
              countryCode,
              cashRoundingMinor: cashRoundingMinor.toString(),
            },
          },
          tx,
        );
        return market;
      })
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === 'P2002') throw taken(); // concurrent create
        throw error;
      });
    return toView(row);
  }

  async update(
    actor: Principal,
    marketId: string,
    input: UpdateMarketInput,
    ctx: RequestContext,
  ): Promise<MarketView> {
    const data: {
      name?: string;
      cashRoundingMinor?: bigint;
      status?: GeoStatusValue;
      countryCode?: string;
      languages?: AppLanguage[];
      defaultLanguage?: AppLanguage;
    } = {};
    if (input.countryCode !== undefined)
      data.countryCode = await this.knownCountry(input.countryCode);
    if (input.name !== undefined) data.name = cleanName(input.name, 'name');
    if (input.cashRoundingMinor !== undefined)
      data.cashRoundingMinor = parseRounding(input.cashRoundingMinor);
    if (input.status !== undefined) data.status = input.status;
    if (input.languages !== undefined) data.languages = input.languages;
    if (input.defaultLanguage !== undefined) data.defaultLanguage = input.defaultLanguage;
    if (Object.keys(data).length === 0) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.', [
        { issue: 'send at least one field' },
      ]);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.market.findUnique({ where: { id: marketId } });
      if (!existing) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
      const switching = data.status !== undefined && data.status !== existing.status;
      const reason = assertActivationAllowed({
        changing: switching,
        mayActivate: actor.permissions.has(Permission.MARKETS_ACTIVATE),
        reason: input.reason,
      });
      let readiness: { key: string; ok: boolean }[] = [];
      if (data.countryCode && existing.countryCode && data.countryCode !== existing.countryCode) {
        throw new DomainError('CONFLICT', 'COUNTRY_FIXED', 'A market cannot change its country.');
      }
      const country = data.countryCode ?? existing.countryCode;
      if (!country) {
        // Rows created before countries: every edit must set the country (NOT VALID CHECK).
        throw new DomainError('INVALID_INPUT', 'COUNTRY_REQUIRED', 'Choose the market’s country.', [
          { field: 'countryCode', issue: 'required' },
        ]);
      }
      if (data.status === 'ACTIVE' && existing.status !== 'ACTIVE') {
        const c = await tx.country.findUniqueOrThrow({ where: { code: country } });
        if (c.status !== 'ACTIVE') {
          throw new DomainError(
            'CONFLICT',
            'PARENT_INACTIVE',
            'Activate the country first: nothing becomes active below an inactive level.',
          );
        }
        // D-004: commercial, financial and operational configuration before activation.
        const items = await this.readiness.assess(marketId, tx);
        readiness = items.map((i) => ({ key: i.key, ok: i.ok }));
        const missing = items.filter((i) => !i.ok);
        if (missing.length > 0) {
          throw new DomainError(
            'CONFLICT',
            'MARKET_NOT_READY',
            'The market is not ready to be activated.',
            missing.map((i) => ({ field: i.key, issue: i.message })),
          );
        }
      }
      if (data.languages || data.defaultLanguage) {
        assertMarketLanguages(
          data.languages ?? existing.languages,
          data.defaultLanguage ?? existing.defaultLanguage,
        );
      }
      const market = await tx.market.update({
        where: { id: marketId },
        data,
        include: { currency: { select: { exponent: true } } },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.userId,
          // Activation and deactivation are their own audit actions (D-004, session 28).
          action: !switching
            ? 'geo.market_updated'
            : data.status === 'ACTIVE'
              ? 'geo.market_activated'
              : 'geo.market_deactivated',
          resourceType: 'market',
          resourceId: marketId,
          requestId: ctx.requestId ?? null,
          metadata: {
            ...(reason ? { reason } : {}),
            ...(switching && data.status === 'ACTIVE' ? { readiness } : {}),
            changed: Object.keys(data),
            ...(data.languages || data.defaultLanguage
              ? { languages: market.languages, defaultLanguage: market.defaultLanguage }
              : {}),
            ...(data.status ? { status: data.status } : {}),
            ...(data.cashRoundingMinor !== undefined
              ? { cashRoundingMinor: data.cashRoundingMinor.toString() }
              : {}),
          },
        },
        tx,
      );
      return market;
    });
    return toView(row);
  }
}
