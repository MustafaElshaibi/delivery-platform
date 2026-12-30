/**
 * File rules (T-STORAGE-001, ADR-0022). Pure: no NestJS, Prisma or storage SDK.
 */

export type FilePurposeValue =
  | 'BRANDING_ASSET'
  | 'COURIER_DOCUMENT'
  | 'PRODUCT_IMAGE'
  | 'MERCHANT_DOCUMENT'
  | 'REFUND_EVIDENCE'
  | 'PAYOUT_EVIDENCE'
  | 'LEDGER_ADJUSTMENT_EVIDENCE'
  | 'INCIDENT_EVIDENCE'
  | 'STORE_LOGO'
  | 'STORE_COVER'
  | 'HOME_BANNER'
  | 'ITEM_CLAIM_PHOTO'
  | 'OFFICE_CASH_EVIDENCE';
export type FileStatusValue = 'PENDING' | 'READY' | 'REJECTED' | 'EXPIRED' | 'DELETED';

const MiB = 1024 * 1024;

export interface PurposeRules {
  /** Public files are read at a fixed URL by anyone; private ones only through the API. */
  isPublic: boolean;
  maxBytes: number;
  /** Types accepted, each checked against the file's own signature at completion. */
  contentTypes: readonly AllowedType[];
  /** Folder of the final object key. */
  folder: string;
  /** Images: the longest side accepted, where stricter than the general limit. */
  maxImageSide?: number;
}

export type AllowedType = 'image/png' | 'image/jpeg' | 'image/webp' | 'application/pdf';

/**
 * Who may use each purpose is decided in the service (permissions, ownership); this is what the
 * file itself must be. SVG is never accepted: it can carry scripts.
 */
export const PURPOSES: Record<FilePurposeValue, PurposeRules> = {
  // Platform logos and images (Wassel branding, T-BRAND-001).
  BRANDING_ASSET: {
    isPublic: true,
    maxBytes: 2 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'image/webp'],
    folder: 'branding',
  },
  // A product's picture (T-CATALOG-003): shown to every customer, uploaded by merchant members.
  PRODUCT_IMAGE: {
    isPublic: true,
    maxBytes: 5 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'image/webp'],
    folder: 'product-images',
  },
  // A branch's logo, shown square (T-MERCHANT-008). Pixels are not resized, so keep it small.
  STORE_LOGO: {
    isPublic: true,
    maxBytes: 2 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'image/webp'],
    folder: 'store-logos',
    maxImageSide: 2048,
  },
  // A branch's cover, shown wide (T-MERCHANT-008).
  STORE_COVER: {
    isPublic: true,
    maxBytes: 5 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'image/webp'],
    folder: 'store-covers',
    maxImageSide: 4096,
  },
  // A banner on the customer home (T-CONTENT-001): shown to every customer, uploaded by staff.
  // Shown wide; pixels are not resized, so keep it small.
  HOME_BANNER: {
    isPublic: true,
    maxBytes: 2 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'image/webp'],
    folder: 'home-banners',
    maxImageSide: 4096,
  },
  // A customer's photo of a wrong or missing item (T-PAYMENT-009): private, read only through
  // the claims module.
  ITEM_CLAIM_PHOTO: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg'],
    folder: 'item-claim-photos',
  },
  // A courier's verification documents (D-022): private to the courier and Operations.
  COURIER_DOCUMENT: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
    folder: 'courier-documents',
  },
  // A merchant's verification documents (D-022, T-MERCHANT-005): read only through the merchants
  // module, which knows who owns the merchant.
  MERCHANT_DOCUMENT: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
    folder: 'merchant-documents',
  },
  // Proof that a cash refund was paid (ADR-0036 §6.4): read only through the payments module.
  REFUND_EVIDENCE: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
    folder: 'refund-evidence',
  },
  // The bank's return evidence for a payout (D-036, settlement R7): read only through settlement.
  PAYOUT_EVIDENCE: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
    folder: 'payout-evidence',
  },
  // Evidence for a ledger adjustment (T-SETTLEMENT-002 R8): read only through the ledger module.
  LEDGER_ADJUSTMENT_EVIDENCE: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
    folder: 'ledger-adjustment-evidence',
  },
  // Evidence of an office cash record (T-SETTLEMENT-008): read only through the payments module.
  OFFICE_CASH_EVIDENCE: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
    folder: 'office-cash-evidence',
  },
  // Photos or PDF of a delivery incident (T-DELIVERY-014): read only through the delivery module.
  INCIDENT_EVIDENCE: {
    isPublic: false,
    maxBytes: 10 * MiB,
    contentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
    folder: 'incident-evidence',
  },
};

export const EXTENSIONS: Record<AllowedType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/** Minutes the client has to upload after asking (the presigned URL lives as long). */
export const UPLOAD_WINDOW_MINUTES = 10;
/** Leftover pending objects older than this are removed by the worker. */
export const PENDING_RETENTION_MINUTES = 60;
/** Lifetime of a private file's download URL. */
export const DOWNLOAD_URL_SECONDS = 300;

/**
 * The type a file really is, from its first bytes (its "magic number"), or null when it is none
 * of the accepted types. The declared type must match it.
 */
export function sniffType(bytes: Uint8Array): AllowedType | null {
  const starts = (sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  // RIFF....WEBP
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  return null;
}

/**
 * A file name safe to keep and show: the last path segment, no control or path characters,
 * at most 120 characters. Null when nothing usable is left. Never used as a storage key.
 */
export function cleanFileName(raw: string | undefined): string | null {
  if (!raw) return null;
  const last = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = last
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : null;
}

/** Final key: `<folder>/<id>.<ext>`. Generated by the server only, never from client input. */
export function objectKeyFor(purpose: FilePurposeValue, id: string, type: AllowedType): string {
  return `${PURPOSES[purpose].folder}/${id}.${EXTENSIONS[type]}`;
}

/** Where the client's upload lands before it is checked. */
export function pendingKeyFor(id: string): string {
  return `pending/${id}`;
}
