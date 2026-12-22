/** Public contract of the settlement module (AGENTS.md §2). */

import type { SealedColumn } from '../../platform/key-rotation/sealed-column.js';

/** Encrypted values this module owns (key rotation). */
export const SETTLEMENT_SEALED_COLUMNS: readonly SealedColumn[] = [
  {
    table: 'payout_destinations',
    column: 'encrypted_details',
    purpose: 'payout-details',
    guarded: true,
  },
];
