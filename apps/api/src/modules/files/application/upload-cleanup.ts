import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../../platform/storage/object-storage.js';
import { PENDING_RETENTION_MINUTES } from '../domain/file-rules.js';

/**
 * Removes what unfinished uploads leave behind (T-STORAGE-001):
 *  - PENDING files whose upload window ended become EXPIRED;
 *  - every object under `pending/` older than an hour is deleted, recorded or not: a presigned
 *    URL can be used again within its lifetime, so the store can hold pending objects the
 *    database no longer expects. Completed uploads were already moved to their final key.
 */
@Injectable()
export class UploadCleanup {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async run(now = new Date()): Promise<{ expired: number; deletedObjects: number }> {
    const { count: expired } = await this.prisma.storedFile.updateMany({
      where: { status: 'PENDING', uploadExpiresAt: { lt: now } },
      data: { status: 'EXPIRED' },
    });
    if (!this.storage.configured) return { expired, deletedObjects: 0 };
    const before = new Date(now.getTime() - PENDING_RETENTION_MINUTES * 60_000);
    const keys = await this.storage.listOlderThan('private', 'pending/', before, 500);
    for (const key of keys) await this.storage.delete('private', key);
    return { expired, deletedObjects: keys.length };
  }
}
