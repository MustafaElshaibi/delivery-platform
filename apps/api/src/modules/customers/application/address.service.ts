import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { MarketQueries, ServiceAreaQueries } from '../../geo/geo.public.js';
import { normalizePhone } from '../../identity/identity.public.js';
import {
  cleanOptional,
  type Coordinates,
  MAX_ADDRESSES_PER_CUSTOMER,
  normalizeCoordinates,
} from '../domain/address-rules.js';
import {
  ADDRESS_FIELDS,
  type AddressField,
  type AddressFieldValues,
  assertAddressFields,
} from '../domain/address-fields.js';
import { bindMarket } from '../domain/market-binding.js';

export interface AddressInput extends AddressFieldValues {
  countryCode?: string;
  label: string;
  details: string;
  courierNotes?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  /** Country selected for a national contactPhone. */
  phoneCountry?: string;
  location: Coordinates;
  /** The customer's explicit market choice where several serve the pin (DC-003). */
  marketId?: string;
}

export interface AddressView extends Record<AddressField, string | null> {
  countryCode: string | null;
  id: string;
  label: string;
  details: string;
  courierNotes: string | null;
  contactName: string | null;
  contactPhone: string | null;
  location: Coordinates;
  marketId: string | null;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface AddressRow extends Record<AddressField, string | null> {
  countryCode: string | null;
  id: string;
  label: string;
  details: string;
  courierNotes: string | null;
  contactName: string | null;
  contactPhone: string | null;
  latitude: number;
  longitude: number;
  marketId: string | null;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface NormalizedAddress {
  label?: string;
  details?: string;
  courierNotes?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  location?: Coordinates;
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'ADDRESS_NOT_FOUND', 'The address was not found.');

export function toAddressView(row: AddressRow): AddressView {
  return {
    id: row.id,
    label: row.label,
    details: row.details,
    courierNotes: row.courierNotes,
    contactName: row.contactName,
    contactPhone: row.contactPhone,
    location: { lat: row.latitude, lng: row.longitude },
    marketId: row.marketId,
    countryCode: row.countryCode,
    ...pickFields(row),
    isDefault: row.isDefault,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const pickFields = (row: AddressFieldValues) =>
  Object.fromEntries(ADDRESS_FIELDS.map((n) => [n, row[n] ?? null])) as Record<
    AddressField,
    string | null
  >;

/** The typed fields present in the input, trimmed; blank clears. */
const givenFields = (input: AddressFieldValues): AddressFieldValues =>
  Object.fromEntries(
    ADDRESS_FIELDS.filter((n) => input[n] !== undefined).map((n) => [n, input[n]?.trim() || null]),
  );

/**
 * Customer delivery addresses (T-USER-001). Every query is scoped to the caller's user id, so
 * another customer's address is indistinguishable from a missing one (404, no enumeration).
 * Mutations of one customer's address book are serialised with an advisory lock, so the
 * per-customer limit and the single default cannot be raced. Deletion is a soft delete: past
 * orders keep their own snapshot and are never affected by edits or deletion.
 */
@Injectable()
export class AddressService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly areas: ServiceAreaQueries,
    private readonly markets: MarketQueries,
  ) {}

  /** A bound market fixes the country; otherwise it is what the customer said. */
  private async countryOf(
    tx: TransactionClient,
    marketId: string | null,
    given: string | undefined,
    current: string | null,
  ): Promise<string | null> {
    const market = marketId ? await this.markets.get(marketId, tx) : null;
    if (!market?.countryCode) return given ?? current;
    if (given && given !== market.countryCode) {
      throw new DomainError(
        'RULE_VIOLATION',
        'ADDRESS_COUNTRY_MISMATCH',
        'This location is in another country.',
        [{ field: 'countryCode', issue: market.countryCode }],
      );
    }
    return market.countryCode;
  }

  async list(userId: string): Promise<AddressView[]> {
    const rows = await this.prisma.address.findMany({
      where: { userId, deletedAt: null },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return rows.map(toAddressView);
  }

  async get(userId: string, addressId: string): Promise<AddressView> {
    const row = await this.prisma.address.findFirst({
      where: { id: addressId, userId, deletedAt: null },
    });
    if (!row) throw notFound();
    return toAddressView(row);
  }

  /** The first address becomes the default; otherwise only when `makeDefault` is true. */
  async create(
    userId: string,
    input: AddressInput & { makeDefault?: boolean },
  ): Promise<AddressView> {
    const data = this.normalize(input);
    const location = normalizeCoordinates(input.location);
    return this.prisma.$transaction(async (tx) => {
      await this.lockAddressBook(tx, userId);
      const live = await tx.address.count({ where: { userId, deletedAt: null } });
      if (live >= MAX_ADDRESSES_PER_CUSTOMER) {
        throw new DomainError(
          'RULE_VIOLATION',
          'ADDRESS_LIMIT_REACHED',
          `You can save up to ${MAX_ADDRESSES_PER_CUSTOMER} addresses. Delete one first.`,
        );
      }
      const isDefault = live === 0 || input.makeDefault === true;
      if (isDefault) {
        await tx.address.updateMany({
          where: { userId, deletedAt: null, isDefault: true },
          data: { isDefault: false },
        });
      }
      const marketId = bindMarket(await this.areas.marketsAt(location, tx), input.marketId);
      const fields = givenFields(input);
      const countryCode = await this.countryOf(tx, marketId, input.countryCode, null);
      if (countryCode) assertAddressFields(countryCode, fields);
      const row = await tx.address.create({
        data: {
          userId,
          label: input.label.trim(),
          details: input.details.trim(),
          courierNotes: data.courierNotes ?? null,
          contactName: data.contactName ?? null,
          contactPhone: data.contactPhone ?? null,
          latitude: location.lat,
          longitude: location.lng,
          marketId,
          countryCode,
          ...fields,
          isDefault,
        },
      });
      return toAddressView(row);
    });
  }

  /**
   * Partial update. `null` clears an optional field; omitted fields stay unchanged. A moved pin
   * or an explicit `marketId` re-resolves the market binding (DC-003).
   */
  async update(
    userId: string,
    addressId: string,
    input: Partial<AddressInput>,
  ): Promise<AddressView> {
    const data = this.normalize(input);
    return this.prisma.$transaction(async (tx) => {
      await this.lockAddressBook(tx, userId);
      const current = await tx.address.findFirst({
        where: { id: addressId, userId, deletedAt: null },
      });
      if (!current) throw notFound();
      const point = data.location ?? { lat: current.latitude, lng: current.longitude };
      const moved = point.lat !== current.latitude || point.lng !== current.longitude;
      const marketId =
        moved || input.marketId
          ? bindMarket(await this.areas.marketsAt(point, tx), input.marketId)
          : current.marketId;
      const fields = givenFields(input);
      const countryCode = await this.countryOf(
        tx,
        marketId,
        input.countryCode,
        current.countryCode,
      );
      // An address saved before the typed fields is only held to them once its place changes.
      const placeChanged =
        moved ||
        data.details !== undefined ||
        input.countryCode !== undefined ||
        Object.keys(fields).length > 0;
      if (placeChanged && countryCode) {
        assertAddressFields(countryCode, { ...pickFields(current), ...fields });
      }
      const row = await tx.address.update({
        where: { id: addressId },
        data: {
          ...(data.label !== undefined ? { label: data.label } : {}),
          ...(data.details !== undefined ? { details: data.details } : {}),
          ...(data.courierNotes !== undefined ? { courierNotes: data.courierNotes } : {}),
          ...(data.contactName !== undefined ? { contactName: data.contactName } : {}),
          ...(data.contactPhone !== undefined ? { contactPhone: data.contactPhone } : {}),
          latitude: point.lat,
          longitude: point.lng,
          marketId,
          countryCode,
          ...fields,
        },
      });
      return toAddressView(row);
    });
  }

  async setDefault(userId: string, addressId: string): Promise<AddressView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAddressBook(tx, userId);
      const target = await tx.address.findFirst({
        where: { id: addressId, userId, deletedAt: null },
      });
      if (!target) throw notFound();
      await tx.address.updateMany({
        where: { userId, deletedAt: null, isDefault: true, id: { not: addressId } },
        data: { isDefault: false },
      });
      const row = await tx.address.update({ where: { id: addressId }, data: { isDefault: true } });
      return toAddressView(row);
    });
  }

  /**
   * Soft delete. No other address is promoted automatically: the customer chooses the next
   * default (the app asks at checkout when none is set).
   */
  async remove(userId: string, addressId: string): Promise<void> {
    const result = await this.prisma.address.updateMany({
      where: { id: addressId, userId, deletedAt: null },
      data: { deletedAt: new Date(), isDefault: false },
    });
    if (result.count !== 1) throw notFound();
  }

  private async lockAddressBook(tx: TransactionClient, userId: string): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`customers:addresses:${userId}`}))::text`;
  }

  /** Normalises a partial input: trims text, cleans optional fields, validates phone and pin. */
  private normalize(input: Partial<AddressInput>): NormalizedAddress {
    const contactPhone = cleanOptional(input.contactPhone);
    return {
      label: input.label?.trim(),
      details: input.details?.trim(),
      courierNotes: cleanOptional(input.courierNotes),
      contactName: cleanOptional(input.contactName),
      contactPhone:
        contactPhone === undefined || contactPhone === null
          ? contactPhone
          : normalizePhone(contactPhone, this.env.DEFAULT_PHONE_REGION, input.phoneCountry),
      location: input.location ? normalizeCoordinates(input.location) : undefined,
    };
  }
}
