import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../platform/database/prisma.service.js';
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
}
