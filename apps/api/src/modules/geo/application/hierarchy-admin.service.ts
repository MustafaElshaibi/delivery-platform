import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  Permission,
  PHONE_COUNTRIES,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { timeZonesOf } from '../domain/country-choices.js';
import { assertActivationAllowed } from '../domain/activation.js';
import { cleanName, validateCityCode } from '../domain/geo-rules.js';
import type { GeoStatusValue } from './geo-admin.service.js';

/**
 * Countries and administrative regions (D-004 hierarchy: country → region → city → service
 * area). Countries are ISO reference data seeded INACTIVE; nothing becomes active by itself.
 * Activation goes top-down: a region needs an active country, a city an active region.
 * Managed under geo.manage (Operations; engineering choice recorded in open-decisions.md).
 */
export interface CountryView {
  code: string;
  nameEn: string;
  nameAr: string;
  dialCode: string;
  defaultLanguage: string;
  status: GeoStatusValue;
  regionCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface RegionView {
  id: string;
  countryCode: string;
  code: string;
  nameEn: string;
  nameAr: string;
  status: GeoStatusValue;
  createdAt: Date;
  updatedAt: Date;
}

export interface CountryInput {
  code: string;
  nameEn: string;
  nameAr: string;
  dialCode: string;
  defaultLanguage: string;
}
export type UpdateCountryInput = Partial<Omit<CountryInput, 'code'>> & {
  status?: GeoStatusValue;
  reason?: string;
};
export interface RegionInput {
  code: string;
  nameEn: string;
  nameAr: string;
  status?: GeoStatusValue;
}
export type UpdateRegionInput = Partial<Omit<RegionInput, 'code'>>;

export const countryNotFound = () =>
  new DomainError('NOT_FOUND', 'COUNTRY_NOT_FOUND', 'This country does not exist.');
export const regionNotFound = () =>
  new DomainError('NOT_FOUND', 'REGION_NOT_FOUND', 'This region does not exist.');
const parentInactive = (what: string) =>
  new DomainError(
    'CONFLICT',
    'PARENT_INACTIVE',
    `Activate the ${what} first: nothing becomes active below an inactive level.`,
  );
const nothingToUpdate = () =>
  new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.', [
    { issue: 'send at least one field' },
  ]);

function countryCode(value: string): string {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) {
    throw new DomainError('INVALID_INPUT', 'INVALID_COUNTRY', 'Use the ISO 3166-1 code.', [
      { field: 'code', issue: 'two letters, e.g. YE' },
    ]);
  }
  return code;
}
function dialCode(value: string): string {
  const code = value.trim().replace(/^\+/, '');
  if (!/^[1-9][0-9]{0,3}$/.test(code)) {
    throw new DomainError('INVALID_INPUT', 'INVALID_COUNTRY', 'The dialling code is not valid.', [
      { field: 'dialCode', issue: 'digits without +, e.g. 967' },
    ]);
  }
  return code;
}
function language(value: string): string {
  const code = value.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(code)) {
    throw new DomainError('INVALID_INPUT', 'INVALID_COUNTRY', 'Use an ISO 639-1 language code.', [
      { field: 'defaultLanguage', issue: 'two letters, e.g. ar' },
    ]);
  }
  return code;
}

@Injectable()
export class HierarchyAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  /** What a new country, market or city can be made of. Names are suggestions, open to change. */
  async choices() {
    const currencies = await this.prisma.currency.findMany({
      select: { code: true, exponent: true, name: true },
      orderBy: { code: 'asc' },
    });
    const countries = PHONE_COUNTRIES.map((c) => ({ ...c, timeZones: timeZonesOf(c.code) }));
    return { countries, currencies };
  }

  async listCountries(): Promise<CountryView[]> {
    const rows = await this.prisma.country.findMany({
      orderBy: { code: 'asc' },
      include: { _count: { select: { regions: true } } },
    });
    return rows.map(({ _count, ...c }) => ({ ...c, regionCount: _count.regions }));
  }

  async createCountry(actor: Principal, input: CountryInput, ctx: RequestContext) {
    const data = {
      code: countryCode(input.code),
      nameEn: cleanName(input.nameEn, 'nameEn'),
      nameAr: cleanName(input.nameAr, 'nameAr'),
      dialCode: dialCode(input.dialCode),
      defaultLanguage: language(input.defaultLanguage),
    };
    if (await this.prisma.country.findUnique({ where: { code: data.code } })) {
      throw new DomainError('CONFLICT', 'COUNTRY_EXISTS', 'This country already exists.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.country.create({ data });
      await this.record(tx, actor, ctx, 'geo.country_created', 'country', data.code, data);
    });
    return this.country(data.code);
  }

  async updateCountry(
    actor: Principal,
    code: string,
    input: UpdateCountryInput,
    ctx: RequestContext,
  ): Promise<CountryView> {
    const key = countryCode(code);
    const data: Record<string, string> = {};
    if (input.nameEn !== undefined) data.nameEn = cleanName(input.nameEn, 'nameEn');
    if (input.nameAr !== undefined) data.nameAr = cleanName(input.nameAr, 'nameAr');
    if (input.dialCode !== undefined) data.dialCode = dialCode(input.dialCode);
    if (input.defaultLanguage !== undefined) data.defaultLanguage = language(input.defaultLanguage);
    if (input.status !== undefined) data.status = input.status;
    if (Object.keys(data).length === 0) throw nothingToUpdate();
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.country.findUnique({ where: { code: key } });
      if (!existing) throw countryNotFound();
      const switching = input.status !== undefined && input.status !== existing.status;
      const reason = assertActivationAllowed({
        changing: switching,
        mayActivate: actor.permissions.has(Permission.MARKETS_ACTIVATE),
        reason: input.reason,
      });
      if (input.status === 'INACTIVE' && existing.status === 'ACTIVE') {
        // Deactivating a country with active regions would leave active cities under it.
        const active = await tx.region.count({ where: { countryCode: key, status: 'ACTIVE' } });
        if (active > 0) {
          throw new DomainError('CONFLICT', 'CHILDREN_ACTIVE', 'Deactivate its regions first.');
        }
      }
      await tx.country.update({ where: { code: key }, data });
      const action = !switching
        ? 'geo.country_updated'
        : input.status === 'ACTIVE'
          ? 'geo.country_activated'
          : 'geo.country_deactivated';
      await this.record(tx, actor, ctx, action, 'country', key, {
        ...(reason ? { reason } : {}),
        changed: Object.keys(data),
        ...(input.status ? { status: input.status } : {}),
      });
    });
    return this.country(key);
  }

  async listRegions(code: string): Promise<RegionView[]> {
    const key = countryCode(code);
    if (!(await this.prisma.country.findUnique({ where: { code: key } }))) throw countryNotFound();
    return this.prisma.region.findMany({ where: { countryCode: key }, orderBy: { code: 'asc' } });
  }

  async createRegion(
    actor: Principal,
    code: string,
    input: RegionInput,
    ctx: RequestContext,
  ): Promise<RegionView> {
    const key = countryCode(code);
    const data = {
      countryCode: key,
      code: validateCityCode(input.code),
      nameEn: cleanName(input.nameEn, 'nameEn'),
      nameAr: cleanName(input.nameAr, 'nameAr'),
      status: input.status ?? 'INACTIVE',
    };
    try {
      return await this.prisma.$transaction(async (tx) => {
        const country = await tx.country.findUnique({ where: { code: key } });
        if (!country) throw countryNotFound();
        if (data.status === 'ACTIVE' && country.status !== 'ACTIVE')
          throw parentInactive('country');
        const region = await tx.region.create({ data });
        await this.record(tx, actor, ctx, 'geo.region_created', 'region', region.id, data);
        return region;
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw new DomainError(
          'CONFLICT',
          'REGION_CODE_TAKEN',
          'A region with this code already exists in this country.',
        );
      }
      throw error;
    }
  }

  async updateRegion(
    actor: Principal,
    regionId: string,
    input: UpdateRegionInput,
    ctx: RequestContext,
  ): Promise<RegionView> {
    const data: Record<string, string> = {};
    if (input.nameEn !== undefined) data.nameEn = cleanName(input.nameEn, 'nameEn');
    if (input.nameAr !== undefined) data.nameAr = cleanName(input.nameAr, 'nameAr');
    if (input.status !== undefined) data.status = input.status;
    if (Object.keys(data).length === 0) throw nothingToUpdate();
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.region.findUnique({
        where: { id: regionId },
        include: { country: { select: { status: true } } },
      });
      if (!existing) throw regionNotFound();
      if (input.status === 'ACTIVE' && existing.country.status !== 'ACTIVE') {
        throw parentInactive('country');
      }
      if (input.status === 'INACTIVE' && existing.status === 'ACTIVE') {
        const active = await tx.city.count({ where: { regionId, status: 'ACTIVE' } });
        if (active > 0) {
          throw new DomainError('CONFLICT', 'CHILDREN_ACTIVE', 'Deactivate its cities first.');
        }
      }
      const region = await tx.region.update({ where: { id: regionId }, data });
      await this.record(tx, actor, ctx, 'geo.region_updated', 'region', regionId, {
        changed: Object.keys(data),
        ...(input.status ? { status: input.status } : {}),
      });
      return region;
    });
  }

  private async country(code: string): Promise<CountryView> {
    const c = await this.prisma.country.findUniqueOrThrow({
      where: { code },
      include: { _count: { select: { regions: true } } },
    });
    const { _count, ...rest } = c;
    return { ...rest, regionCount: _count.regions };
  }

  private record(
    tx: TransactionClient,
    actor: Principal,
    ctx: RequestContext,
    action: string,
    resourceType: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType,
        // country codes are not UUIDs: keep them in the metadata
        resourceId: resourceType === 'country' ? null : resourceId,
        requestId: ctx.requestId ?? null,
        metadata: resourceType === 'country' ? { countryCode: resourceId, ...metadata } : metadata,
      },
      tx,
    );
  }
}
