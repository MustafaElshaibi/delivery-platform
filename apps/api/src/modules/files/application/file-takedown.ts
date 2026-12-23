import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../../platform/storage/object-storage.js';
import type { FilePurposeValue } from '../domain/file-rules.js';

/**
 * Takes a public file down for a module that moderates it (a picture that breaks the rules). The
 * CALLER authorizes and audits. Two steps, so no storage call happens inside the transaction:
 * `markDeleted` in the caller's transaction, then `removeBytes` after it committed.
 */
@Injectable()
export class FileTakedown {
  constructor(@Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage) {}

  requireStorage(): void {
    if (!this.storage.configured) {
      throw new DomainError(
        'UNAVAILABLE',
        'STORAGE_NOT_CONFIGURED',
        'File storage is not configured on this server.',
      );
    }
  }

  /** The object key to remove, or null when there is no READY public file of that purpose. */
  async markDeleted(
    tx: TransactionClient,
    purpose: FilePurposeValue,
    fileId: string,
    byUserId: string,
  ): Promise<string | null> {
    const f = await tx.storedFile.findFirst({
      where: { id: fileId, purpose, isPublic: true, status: 'READY' },
      select: { objectKey: true },
    });
    if (!f) return null;
    const done = await tx.storedFile.updateMany({
      where: { id: fileId, status: 'READY' },
      data: { status: 'DELETED', deletedAt: new Date(), deletedById: byUserId },
    });
    return done.count === 1 ? f.objectKey : null;
  }

  async removeBytes(objectKey: string): Promise<void> {
    await this.storage.delete('public', objectKey);
  }
}
