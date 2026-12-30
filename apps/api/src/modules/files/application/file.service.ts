import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { accessRefusal, DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  assertUnderHourlyQuota,
  quotaWindowStart,
} from '../../../platform/rate-limit/account-quota.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../../platform/storage/object-storage.js';
import { Permission, type Principal, type RequestContext } from '../../identity/identity.public.js';
import { FileRemovalRules } from './file-removal-rules.js';
import { FileUploadRules } from './file-upload-rules.js';
import { FileTakedown } from './file-takedown.js';
import {
  type AllowedType,
  cleanFileName,
  DOWNLOAD_URL_SECONDS,
  type FilePurposeValue,
  type FileStatusValue,
  objectKeyFor,
  pendingKeyFor,
  PURPOSES,
  sniffType,
  UPLOAD_WINDOW_MINUTES,
} from '../domain/file-rules.js';
import { cleanImage, type ImageType } from '../domain/image-clean.js';

export interface UploadTicket {
  fileId: string;
  /** PUT the bytes here, with exactly this Content-Type and size, before `expiresAt`. */
  uploadUrl: string;
  method: 'PUT';
  headers: { 'Content-Type': string };
  expiresAt: Date;
}

export interface FileView {
  id: string;
  purpose: FilePurposeValue;
  isPublic: boolean;
  status: FileStatusValue;
  contentType: string;
  sizeBytes: number;
  sha256: string | null;
  originalName: string | null;
  ownerId: string;
  createdAt: Date;
  completedAt: Date | null;
  /** Public: the permanent URL. Private: a short-lived URL (5 min). Null unless READY. */
  url: string | null;
  urlExpiresAt: Date | null;
}

type Row = {
  id: string;
  purpose: FilePurposeValue;
  isPublic: boolean;
  status: FileStatusValue;
  objectKey: string;
  contentType: string;
  sizeBytes: number;
  sha256: string | null;
  originalName: string | null;
  ownerId: string;
  createdById: string;
  uploadExpiresAt: Date;
  createdAt: Date;
  completedAt: Date | null;
};

/** Pictures a merchant member uploads; the module that shows one decides who may remove it. */
const MERCHANT_PICTURES: ReadonlySet<FilePurposeValue> = new Set([
  'PRODUCT_IMAGE',
  'STORE_LOGO',
  'STORE_COVER',
]);

const notFound = () => new DomainError('NOT_FOUND', 'FILE_NOT_FOUND', 'File not found.');
const forbidden = () =>
  new DomainError('FORBIDDEN', 'FORBIDDEN', 'You do not have permission to do this.');

/** Purposes that only their owning module reads; kept, never removed here. */
const MODULE_OWNED: ReadonlySet<string> = new Set([
  'MERCHANT_DOCUMENT',
  'REFUND_EVIDENCE',
  'PAYOUT_EVIDENCE',
  'LEDGER_ADJUSTMENT_EVIDENCE',
  'INCIDENT_EVIDENCE',
  'ITEM_CLAIM_PHOTO',
  'OFFICE_CASH_EVIDENCE',
]);

/**
 * Files (T-STORAGE-001, ADR-0022). Upload in three steps, so the bytes never pass through the API
 * on the way in and are always checked before anyone can use them:
 *  1. `start`: the client says what it uploads; the API records a PENDING file and returns a
 *     presigned PUT for `pending/<id>` in the private bucket, signed for that exact size;
 *  2. the client PUTs the bytes to the store;
 *  3. `complete`: the API reads the object back, checks size and real type (file signature),
 *     stores it under its final key (public or private bucket) and marks it READY. A refused
 *     file is REJECTED and its bytes removed.
 * Who may use a purpose: BRANDING_ASSET needs `branding.manage`; COURIER_DOCUMENT belongs to the
 * courier who uploads it, and Operations (`couriers.manage`) may read it (audited, D-023).
 * MERCHANT_DOCUMENT is only uploaded here: the merchants module decides who reads it, so the
 * uploader gets no read or delete right of their own (a removed member keeps nothing).
 * REFUND_EVIDENCE works the same way: finance evidence, read (audited) only through payments.
 * PAYOUT_EVIDENCE (a bank's return evidence) is finance evidence read only through settlement.
 * ITEM_CLAIM_PHOTO (a customer's photo of a wrong item) is read only through claims.
 * INCIDENT_EVIDENCE (a courier's or staff photo of a failed delivery) is read only through the
 * delivery module.
 */
@Injectable()
export class FileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly removal: FileRemovalRules,
    private readonly uploads: FileUploadRules,
    private readonly takedown: FileTakedown,
  ) {}

  private requireStorage(): void {
    if (!this.storage.configured) {
      throw new DomainError(
        'UNAVAILABLE',
        'STORAGE_NOT_CONFIGURED',
        'File storage is not configured on this server.',
      );
    }
  }

  private mayUpload(principal: Principal, purpose: FilePurposeValue): boolean {
    switch (purpose) {
      case 'BRANDING_ASSET':
        return principal.permissions.has(Permission.BRANDING_MANAGE);
      case 'HOME_BANNER':
        // Attaching it to a banner checks the same permission (BannerAdmin).
        return principal.permissions.has(Permission.BANNERS_MANAGE);
      case 'COURIER_DOCUMENT':
        return principal.permissions.has(Permission.COURIER_WORK);
      case 'PRODUCT_IMAGE':
      case 'STORE_LOGO':
      case 'STORE_COVER':
        // Attaching it checks the branch and the capability (CatalogService, StoreService).
        return principal.permissions.has(Permission.MERCHANT_PORTAL);
      case 'MERCHANT_DOCUMENT':
        // Attaching it to a merchant checks ownership (MerchantDocumentService).
        return (
          principal.permissions.has(Permission.MERCHANT_PORTAL) ||
          principal.permissions.has(Permission.MERCHANTS_MANAGE)
        );
      case 'ITEM_CLAIM_PHOTO':
        // Attaching it to a claim checks that the order is the uploader's (ClaimsService).
        return principal.permissions.has(Permission.ORDERS_OWN);
      case 'REFUND_EVIDENCE':
        return principal.permissions.has(Permission.REFUNDS_DISBURSE);
      case 'PAYOUT_EVIDENCE':
        return principal.permissions.has(Permission.PAYOUTS_RECONCILE);
      case 'LEDGER_ADJUSTMENT_EVIDENCE':
        return principal.permissions.has(Permission.LEDGER_ADJUSTMENTS_PROPOSE);
      case 'OFFICE_CASH_EVIDENCE':
        // A record's proposer or its confirmer attaches it.
        return (
          principal.permissions.has(Permission.OFFICE_CASH_RECORD) ||
          principal.permissions.has(Permission.OFFICE_CASH_APPROVE)
        );
      case 'INCIDENT_EVIDENCE':
        // Attaching it checks the courier's delivery or deliveries.manage (IncidentEvidenceService).
        return (
          principal.permissions.has(Permission.COURIER_WORK) ||
          principal.permissions.has(Permission.DELIVERIES_MANAGE)
        );
    }
  }

  /** Reading needs ownership or the purpose's staff permission; `exceptional` = staff access. */
  private readAccess(principal: Principal, f: Row): 'own' | 'staff' | null {
    switch (f.purpose) {
      case 'BRANDING_ASSET':
        return principal.permissions.has(Permission.BRANDING_MANAGE) ? 'staff' : null;
      case 'HOME_BANNER':
        return principal.permissions.has(Permission.BANNERS_MANAGE) ? 'staff' : null;
      case 'COURIER_DOCUMENT':
        if (f.ownerId === principal.userId) return 'own';
        return principal.permissions.has(Permission.COURIERS_MANAGE) ? 'staff' : null;
      case 'PRODUCT_IMAGE':
      case 'STORE_LOGO':
      case 'STORE_COVER':
        return f.ownerId === principal.userId ? 'own' : null; // public at its URL anyway
      case 'MERCHANT_DOCUMENT':
      case 'REFUND_EVIDENCE':
      case 'PAYOUT_EVIDENCE':
      case 'LEDGER_ADJUSTMENT_EVIDENCE':
      case 'OFFICE_CASH_EVIDENCE':
      case 'INCIDENT_EVIDENCE':
      case 'ITEM_CLAIM_PHOTO':
        return null;
    }
  }

  async start(
    principal: Principal,
    input: { purpose: FilePurposeValue; contentType: string; sizeBytes: number; fileName?: string },
  ): Promise<UploadTicket> {
    this.requireStorage();
    if (!this.mayUpload(principal, input.purpose)) throw forbidden();
    await this.uploads.assert(input.purpose, principal);
    const rules = PURPOSES[input.purpose];
    if (!(rules.contentTypes as readonly string[]).includes(input.contentType)) {
      throw new DomainError(
        'INVALID_INPUT',
        'FILE_TYPE_NOT_ALLOWED',
        'This file type is not allowed.',
        [{ field: 'contentType', issue: `one of ${rules.contentTypes.join(', ')}` }],
      );
    }
    if (
      !Number.isInteger(input.sizeBytes) ||
      input.sizeBytes < 1 ||
      input.sizeBytes > rules.maxBytes
    ) {
      throw new DomainError('INVALID_INPUT', 'FILE_TOO_LARGE', 'This file is too large.', [
        { field: 'sizeBytes', issue: `1 to ${rules.maxBytes} bytes` },
      ]);
    }
    const contentType = input.contentType as AllowedType;
    const expiresAt = new Date(Date.now() + UPLOAD_WINDOW_MINUTES * 60_000);
    const row = await this.prisma.$transaction(async (tx) => {
      // One account's uploads are serialized, so parallel requests cannot pass the quota.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`upload-quota:${principal.userId}`}))`;
      assertUnderHourlyQuota(
        await tx.storedFile.count({
          where: { ownerId: principal.userId, createdAt: { gt: quotaWindowStart() } },
        }),
        this.env.ACCOUNT_UPLOADS_PER_HOUR,
        'UPLOAD_HOURLY_LIMIT',
        'You uploaded many files in a short time. Please try again later.',
      );
      const id = (await tx.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`)[0]!.id;
      return tx.storedFile.create({
        data: {
          id,
          purpose: input.purpose,
          isPublic: rules.isPublic,
          objectKey: objectKeyFor(input.purpose, id, contentType),
          contentType,
          sizeBytes: input.sizeBytes,
          originalName: cleanFileName(input.fileName),
          ownerId: principal.userId,
          createdById: principal.userId,
          uploadExpiresAt: expiresAt,
        },
      });
    });
    const uploadUrl = await this.storage.presignPut('private', pendingKeyFor(row.id), {
      contentType,
      sizeBytes: input.sizeBytes,
      expiresInSeconds: UPLOAD_WINDOW_MINUTES * 60,
    });
    return {
      fileId: row.id,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      expiresAt,
    };
  }

  async complete(principal: Principal, fileId: string, ctx: RequestContext): Promise<FileView> {
    this.requireStorage();
    const f = (await this.prisma.storedFile.findUnique({ where: { id: fileId } })) as Row | null;
    if (!f) throw notFound();
    if (f.createdById !== principal.userId) throw accessRefusal(notFound());
    if (f.status === 'READY') return this.afterUpload(principal, fileId, ctx);
    if (f.status !== 'PENDING') {
      throw new DomainError(
        'CONFLICT',
        'UPLOAD_NOT_PENDING',
        'This upload can no longer be completed.',
      );
    }
    if (f.uploadExpiresAt.getTime() <= Date.now()) {
      throw new DomainError(
        'CONFLICT',
        'UPLOAD_EXPIRED',
        'The upload window has passed. Start again.',
      );
    }
    const rules = PURPOSES[f.purpose];
    const pending = pendingKeyFor(f.id);
    const bytes = await this.storage.getBytes('private', pending, rules.maxBytes);
    if (!bytes) {
      throw new DomainError('CONFLICT', 'UPLOAD_MISSING', 'The file has not been uploaded yet.');
    }
    const reason =
      bytes.byteLength !== f.sizeBytes
        ? 'size differs from the declared size'
        : sniffType(bytes) !== f.contentType
          ? 'content is not the declared type'
          : null;
    if (reason) {
      await this.storage.delete('private', pending);
      await this.prisma.storedFile.updateMany({
        where: { id: f.id, status: 'PENDING' },
        data: { status: 'REJECTED', rejectedReason: reason },
      });
      throw new DomainError('RULE_VIOLATION', 'FILE_CONTENT_REJECTED', 'The file was refused.', [
        { field: 'file', issue: reason },
      ]);
    }
    // Images are rewritten without identifying metadata and checked for size (T-CATALOG-003).
    let stored: Uint8Array = bytes;
    if (f.contentType.startsWith('image/')) {
      const cleaned = cleanImage(bytes, f.contentType as ImageType, rules.maxImageSide);
      if (!cleaned.ok) {
        await this.storage.delete('private', pending);
        await this.prisma.storedFile.updateMany({
          where: { id: f.id, status: 'PENDING' },
          data: { status: 'REJECTED', rejectedReason: cleaned.reason },
        });
        throw new DomainError('RULE_VIOLATION', 'FILE_CONTENT_REJECTED', 'The file was refused.', [
          { field: 'file', issue: cleaned.reason },
        ]);
      }
      stored = cleaned.bytes;
    }
    const sha256 = createHash('sha256').update(stored).digest('hex');
    // Written once from the checked bytes (re-encoding of images can slot in here later).
    await this.storage.put(f.isPublic ? 'public' : 'private', f.objectKey, stored, f.contentType);
    const done = await this.prisma.storedFile.updateMany({
      where: { id: f.id, status: 'PENDING' },
      data: { status: 'READY', sha256, completedAt: new Date() },
    });
    await this.storage.delete('private', pending);
    if (done.count !== 1) {
      // A concurrent completion won; it wrote the same checked bytes to the same key.
      return this.afterUpload(principal, fileId, ctx);
    }
    await this.audit.record({
      actorType: 'USER',
      actorId: principal.userId,
      action: 'file.uploaded',
      resourceType: 'stored_file',
      resourceId: f.id,
      requestId: ctx.requestId ?? null,
      metadata: { purpose: f.purpose, sizeBytes: f.sizeBytes, contentType: f.contentType },
    });
    return this.afterUpload(principal, fileId, ctx);
  }

  /** What `complete` returns: the file, without a URL where the uploader may not read it. */
  private async afterUpload(
    principal: Principal,
    fileId: string,
    ctx: RequestContext,
  ): Promise<FileView> {
    const f = (await this.prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } })) as Row;
    if (!MODULE_OWNED.has(f.purpose)) return this.view(principal, fileId, ctx);
    return this.toView(f, null, null);
  }

  private toView(f: Row, url: string | null, urlExpiresAt: Date | null): FileView {
    return {
      id: f.id,
      purpose: f.purpose,
      isPublic: f.isPublic,
      status: f.status,
      contentType: f.contentType,
      sizeBytes: f.sizeBytes,
      sha256: f.sha256,
      originalName: f.originalName,
      ownerId: f.ownerId,
      createdAt: f.createdAt,
      completedAt: f.completedAt,
      url,
      urlExpiresAt,
    };
  }

  async view(principal: Principal, fileId: string, ctx: RequestContext): Promise<FileView> {
    this.requireStorage();
    const f = (await this.prisma.storedFile.findUnique({ where: { id: fileId } })) as
      (Row & { status: FileStatusValue }) | null;
    if (!f || f.status === 'DELETED') throw notFound();
    const access =
      f.createdById === principal.userId && !MODULE_OWNED.has(f.purpose)
        ? 'own'
        : this.readAccess(principal, f);
    if (!access) throw accessRefusal(notFound()); // no existence leak
    let url: string | null = null;
    let urlExpiresAt: Date | null = null;
    if (f.status === 'READY') {
      if (f.isPublic) {
        url = this.storage.publicUrl(f.objectKey);
      } else {
        url = await this.storage.presignGet('private', f.objectKey, {
          expiresInSeconds: DOWNLOAD_URL_SECONDS,
          ...(f.originalName ? { downloadName: f.originalName } : {}),
        });
        urlExpiresAt = new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000);
        if (access === 'staff') {
          // D-023: staff reading someone's private document is exceptional access.
          await this.audit.record({
            actorType: 'USER',
            actorId: principal.userId,
            action: 'file.viewed',
            resourceType: 'stored_file',
            resourceId: f.id,
            requestId: ctx.requestId ?? null,
            metadata: { purpose: f.purpose, ownerId: f.ownerId },
          });
        }
      }
    }
    return this.toView(f, url, urlExpiresAt);
  }

  /** The owner (or, for branding, a holder of branding.manage) removes a READY file. */
  async remove(principal: Principal, fileId: string, ctx: RequestContext): Promise<void> {
    this.requireStorage();
    const f = (await this.prisma.storedFile.findUnique({ where: { id: fileId } })) as Row | null;
    // Verification documents are kept (D-022 retention): nobody removes them here.
    if (!f || f.status !== 'READY' || MODULE_OWNED.has(f.purpose)) throw notFound();
    // A merchant's picture also needs a portal session and whatever its use requires.
    // A banner's picture belongs to the platform, and not while a banner shows it.
    const allowed =
      f.purpose === 'BRANDING_ASSET'
        ? principal.permissions.has(Permission.BRANDING_MANAGE)
        : f.purpose === 'HOME_BANNER'
          ? principal.permissions.has(Permission.BANNERS_MANAGE) &&
            (await this.removal.allows(f.purpose, f.id, principal))
          : f.ownerId === principal.userId &&
            (!MERCHANT_PICTURES.has(f.purpose) ||
              (principal.permissions.has(Permission.MERCHANT_PORTAL) &&
                (await this.removal.allows(f.purpose, f.id, principal))));
    if (!allowed) throw accessRefusal(notFound());
    // The worker removes the bytes and retries, so a storage error cannot leave them behind.
    const done = await this.prisma.$transaction((tx) =>
      this.takedown.deleteReady(tx, f.id, principal.userId),
    );
    if (!done) throw notFound();
    await this.audit.record({
      actorType: 'USER',
      actorId: principal.userId,
      action: 'file.deleted',
      resourceType: 'stored_file',
      resourceId: f.id,
      requestId: ctx.requestId ?? null,
      metadata: { purpose: f.purpose },
    });
  }
}
