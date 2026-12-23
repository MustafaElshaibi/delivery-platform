import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Store types (D-068, D-069, ADR-0046): what kind of shop a branch is, as managed data, with the
 * behaviour that hangs on it. Framework-free.
 */

/** Icons the apps can draw. A type picks one; adding a key is a code change in every client. */
export const STORE_TYPE_ICONS = [
  'restaurant',
  'grocery',
  'supermarket',
  'shop',
  'pharmacy',
  'home_kitchen',
  'bakery',
  'flowers',
  'electronics',
  'other',
] as const;
export type StoreTypeIcon = (typeof STORE_TYPE_ICONS)[number];

export const STORE_TYPE_CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

export const MERCHANT_DOCUMENT_TYPES = [
  'COMMERCIAL_REGISTRATION',
  'OWNER_ID',
  'TAX_CERTIFICATE',
  'ACTIVITY_LICENCE',
  'FOOD_SAFETY',
  'OTHER',
] as const;
export type MerchantDocumentTypeValue = (typeof MERCHANT_DOCUMENT_TYPES)[number];

/** What a customer may be told about a branch's type. */
export interface StoreTypeSummary {
  code: string;
  name: string;
  nameAr: string;
  icon: string;
}

/**
 * For a branch whose type hides its address, the customer sees no courier position while the
 * courier is this close (straight line) to the exact pickup point: the first positions after
 * pickup are at the door (D-068). Wide enough to cover the streets around it.
 */
export const HIDDEN_PICKUP_RADIUS_METERS = 1000;

/**
 * The point of a branch whose type hides its address: 2 decimals, about a kilometre. Display only;
 * distance, coverage and couriers use the exact point.
 */
export function coarsePoint(point: { lat: number; lng: number }): { lat: number; lng: number } {
  const round = (v: number) => Math.round(v * 100) / 100;
  return { lat: round(point.lat), lng: round(point.lng) };
}

/** The required document types without an accepted document, in the required order. */
export function missingDocuments<T extends string>(
  required: readonly T[],
  accepted: readonly string[],
): T[] {
  return required.filter((type) => !accepted.includes(type));
}

export interface GateFlags {
  regulated: boolean;
  requiredDocuments: readonly string[];
}

/**
 * Whether a change loosens the gate of a regulated type: it stops being regulated, or one of its
 * required documents is dropped. Such a change needs `markets.activate`, step-up and a reason.
 */
export function loosensRegulation(before: GateFlags, after: GateFlags): boolean {
  if (!before.regulated) return false;
  return (
    !after.regulated || before.requiredDocuments.some((d) => !after.requiredDocuments.includes(d))
  );
}

export function assertStoreTypeCode(code: string): string {
  if (!STORE_TYPE_CODE.test(code)) {
    throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'The type code is not valid.', [
      { field: 'code', issue: 'capital letters, digits and _, 2–32, starting with a letter' },
    ]);
  }
  return code;
}
