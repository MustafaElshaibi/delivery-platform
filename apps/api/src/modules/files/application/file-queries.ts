import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../../platform/storage/object-storage.js';
import { DOWNLOAD_URL_SECONDS, type FilePurposeValue, PURPOSES } from '../domain/file-rules.js';

export interface PublicFileRef {
  url: string;
  contentType: string;
}

export interface FileFacts {
  contentType: string;
  sizeBytes: number;
  originalName: string | null;
}

/** Read-only file facts for other modules (files.public.ts). */
@Injectable()
export class FileQueries {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  /**
   * The READY public files of a purpose among `ids`, with their permanent URLs. Anything else
   * (unknown, private, another purpose, not finished, deleted) is simply absent.
   */
  async publicFiles(
    purpose: FilePurposeValue,
    ids: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, PublicFileRef>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0 || !this.storage.configured) return new Map();
    const rows = await db.storedFile.findMany({
      where: { id: { in: wanted }, purpose, isPublic: true, status: 'READY' },
      select: { id: true, objectKey: true, contentType: true },
    });
    return new Map(
      rows.map((r) => [
        r.id,
        { url: this.storage.publicUrl(r.objectKey), contentType: r.contentType },
      ]),
    );
  }

  /** The bytes of a READY public file, or null when there is no such file (any more). */
  async publicBytes(
    purpose: FilePurposeValue,
    fileId: string,
  ): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    if (!this.storage.configured) return null;
    const file = await this.prisma.storedFile.findFirst({
      where: { id: fileId, purpose, isPublic: true, status: 'READY' },
      select: { objectKey: true, contentType: true },
    });
    if (!file) return null;
    const bytes = await this.storage.getBytes('public', file.objectKey, PURPOSES[purpose].maxBytes);
    return bytes && { bytes, contentType: file.contentType };
  }

  /** Name, type and size of files of a purpose, for the module that owns the link to them. */
  async facts(purpose: FilePurposeValue, ids: readonly string[]): Promise<Map<string, FileFacts>> {
    const rows = await this.prisma.storedFile.findMany({
      where: { id: { in: [...ids] }, purpose },
      select: { id: true, contentType: true, sizeBytes: true, originalName: true },
    });
    return new Map(rows.map(({ id, ...facts }) => [id, facts]));
  }

  /**
   * A short-lived URL for a READY private file. The CALLER must already have authorized the read
   * (and audited it where required): this method checks nothing about who is asking.
   */
  async privateDownload(
    purpose: FilePurposeValue,
    fileId: string,
  ): Promise<{ url: string; expiresAt: Date }> {
    if (!this.storage.configured) {
      throw new DomainError(
        'UNAVAILABLE',
        'STORAGE_NOT_CONFIGURED',
        'File storage is not configured on this server.',
      );
    }
    const f = await this.prisma.storedFile.findFirst({
      where: { id: fileId, purpose, isPublic: false, status: 'READY' },
      select: { objectKey: true, originalName: true },
    });
    if (!f) throw new DomainError('NOT_FOUND', 'FILE_NOT_FOUND', 'File not found.');
    const url = await this.storage.presignGet('private', f.objectKey, {
      expiresInSeconds: DOWNLOAD_URL_SECONDS,
      ...(f.originalName ? { downloadName: f.originalName } : {}),
    });
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000) };
  }

  /**
   * Whether `userId` may attach this file: a READY file of the purpose that the same user
   * uploaded. Another member's upload, or anything not finished, cannot be attached.
   */
  async isAttachable(purpose: FilePurposeValue, fileId: string, userId: string): Promise<boolean> {
    const row = await this.prisma.storedFile.findFirst({
      where: { id: fileId, purpose, status: 'READY', createdById: userId },
      select: { id: true },
    });
    return row !== null;
  }
}
