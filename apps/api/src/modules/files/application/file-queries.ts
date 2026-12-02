import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../../platform/storage/object-storage.js';
import type { FilePurposeValue } from '../domain/file-rules.js';

export interface PublicFileRef {
  url: string;
  contentType: string;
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
  ): Promise<Map<string, PublicFileRef>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0 || !this.storage.configured) return new Map();
    const rows = await this.prisma.storedFile.findMany({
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
