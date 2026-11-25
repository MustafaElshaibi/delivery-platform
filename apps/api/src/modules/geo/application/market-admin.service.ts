import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { cleanName, validateCityCode } from '../domain/geo-rules.js';
import type { GeoStatusValue } from './geo-admin.service.js';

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
  /** Decimal string of minor units (API money convention). */
  cashRoundingMinor: string;
  status: GeoStatusValue;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMarketInput {
  code: string;
  name: string;
  currencyCode: string;
  cashRoundingMinor: string;
  status?: GeoStatusValue;
}
export type UpdateMarketInput = Partial<
  Pick<CreateMarketInput, 'name' | 'cashRoundingMinor' | 'status'>
>;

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
  cashRoundingMinor: bigint;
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
  cashRoundingMinor: m.cashRoundingMinor.toString(),
  status: m.status,
  createdAt: m.createdAt,
  updatedAt: m.updatedAt,
});

@Injectable()
export class MarketAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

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
    const taken = () =>
      new DomainError('CONFLICT', 'MARKET_CODE_TAKEN', 'A market with this code already exists.');
    if (await this.prisma.market.findUnique({ where: { code } })) throw taken();
    const row = await this.prisma
      .$transaction(async (tx) => {
        const market = await tx.market.create({
          data: { code, name, currencyCode, cashRoundingMinor, status: input.status ?? 'INACTIVE' },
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
            metadata: { code, currencyCode, cashRoundingMinor: cashRoundingMinor.toString() },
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
    const data: { name?: string; cashRoundingMinor?: bigint; status?: GeoStatusValue } = {};
    if (input.name !== undefined) data.name = cleanName(input.name, 'name');
    if (input.cashRoundingMinor !== undefined)
      data.cashRoundingMinor = parseRounding(input.cashRoundingMinor);
    if (input.status !== undefined) data.status = input.status;
    if (Object.keys(data).length === 0) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.', [
        { issue: 'send at least one field' },
      ]);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.market.findUnique({ where: { id: marketId } });
      if (!existing) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
      const market = await tx.market.update({
        where: { id: marketId },
        data,
        include: { currency: { select: { exponent: true } } },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'geo.market_updated',
          resourceType: 'market',
          resourceId: marketId,
          requestId: ctx.requestId ?? null,
          metadata: {
            changed: Object.keys(data),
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
