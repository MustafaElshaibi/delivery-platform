import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import type { FilePurposeValue } from '../domain/file-rules.js';
import { FILE_DELETED_EVENT } from './file-events.js';

/**
 * Deletes files. The row becomes DELETED and an event is written in the CALLER's transaction; the
 * worker then removes the bytes and retries until storage accepts it, so a storage error never
 * leaves a deleted file readable for good. The caller authorizes and audits.
 */
@Injectable()
export class FileTakedown {
  constructor(private readonly outbox: OutboxWriter) {}

  /** A public file a module moderates (a picture that breaks the rules), if it is still READY. */
  async markDeleted(
    tx: TransactionClient,
    purpose: FilePurposeValue,
    fileId: string,
    byUserId: string,
  ): Promise<boolean> {
    const f = await tx.storedFile.findFirst({
      where: { id: fileId, purpose, isPublic: true },
      select: { id: true },
    });
    return f !== null && (await this.deleteReady(tx, fileId, byUserId));
  }

  /** Any READY file; false when it is not READY (any more). */
  async deleteReady(tx: TransactionClient, fileId: string, byUserId: string): Promise<boolean> {
    const done = await tx.storedFile.updateMany({
      where: { id: fileId, status: 'READY' },
      data: { status: 'DELETED', deletedAt: new Date(), deletedById: byUserId },
    });
    if (done.count !== 1) return false;
    await this.outbox.append(tx, {
      eventType: FILE_DELETED_EVENT,
      aggregateType: 'stored_file',
      aggregateId: fileId,
      payload: { fileId },
    });
    return true;
  }
}
