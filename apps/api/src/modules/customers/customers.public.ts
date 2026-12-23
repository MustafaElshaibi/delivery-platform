import { Injectable } from '@nestjs/common';
import { PrismaService, type TransactionClient } from '../../platform/database/prisma.service.js';
import { addressLine } from './domain/address-fields.js';
import type { Coordinates } from './domain/address-rules.js';

/**
 * Public contract of the customers module (AGENTS.md §2).
 *
 * Ordering copies this snapshot into the order at creation (TR-A11), inside the same transaction,
 * so later edits or deletion of the saved address never change an existing order.
 */
export interface AddressSnapshot {
  addressId: string;
  label: string;
  details: string;
  courierNotes: string | null;
  contactName: string | null;
  /** Null → ordering falls back to the account phone. */
  contactPhone: string | null;
  location: Coordinates;
  /** Bound settlement market (DC-003); null when not bound. */
  marketId: string | null;
}

@Injectable()
export class AddressQueries {
  constructor(private readonly prisma: PrismaService) {}

  /** Returns the caller's live address as a snapshot, or null (missing, deleted, or not theirs). */
  async snapshotFor(
    tx: TransactionClient,
    userId: string,
    addressId: string,
  ): Promise<AddressSnapshot | null> {
    const row = await tx.address.findFirst({ where: { id: addressId, userId, deletedAt: null } });
    if (!row) return null;
    return {
      addressId: row.id,
      label: row.label,
      details: addressLine(row, row.details, row.countryCode),
      courierNotes: row.courierNotes,
      contactName: row.contactName,
      contactPhone: row.contactPhone,
      location: { lat: row.latitude, lng: row.longitude },
      marketId: row.marketId,
    };
  }

  /** The market of the user's default address, when it is bound to one (message routing). */
  async defaultMarketOf(userId: string): Promise<string | null> {
    const row = await this.prisma.address.findFirst({
      where: { userId, isDefault: true, deletedAt: null },
      select: { marketId: true },
    });
    return row?.marketId ?? null;
  }

  /** Which of these users have a live address bound to the market (staff directory). */
  async usersWithAddressIn(marketId: string, userIds: string[]): Promise<string[]> {
    const rows = await this.prisma.address.findMany({
      where: { marketId, userId: { in: userIds }, deletedAt: null },
      distinct: ['userId'],
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /** Saved addresses for a staff profile view (audited by the caller): no pin, no contacts. */
  async listForStaff(userId: string): Promise<
    {
      addressId: string;
      label: string;
      line: string;
      marketId: string | null;
      isDefault: boolean;
    }[]
  > {
    const rows = await this.prisma.address.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      addressId: r.id,
      label: r.label,
      line: addressLine(r, r.details, r.countryCode),
      marketId: r.marketId,
      isDefault: r.isDefault,
    }));
  }
}
