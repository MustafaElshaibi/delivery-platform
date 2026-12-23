import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { FileRemovalRules, FileTakedown } from '../../files/files.public.js';
import { cleanText } from '../domain/merchant-rules.js';
import { type MemberPrincipal, MembershipAccess, storeNotFound } from './membership-access.js';
import { type Actor, StoreService, type StoreView } from './store.service.js';

export type StorePictureSlot = 'logo' | 'cover';

const SLOTS = {
  logo: { purpose: 'STORE_LOGO', column: 'logoFileId' },
  cover: { purpose: 'STORE_COVER', column: 'coverFileId' },
} as const;

/**
 * Branch pictures (T-MERCHANT-008). Merchants set them through the branch settings; here are the
 * two other rules:
 *  - a picture in use belongs to the branch, not to its uploader: removing the file needs
 *    `store.settings` in every branch that shows it (as product pictures, T-SEC-001);
 *  - platform staff take down a picture that breaks the rules, with a reason. The file is deleted,
 *    so it cannot be shown or attached again. Nobody is told yet.
 */
@Injectable()
export class StorePictures implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rules: FileRemovalRules,
    private readonly takedown: FileTakedown,
    private readonly access: MembershipAccess,
    private readonly stores: StoreService,
    private readonly audit: AuditLogService,
  ) {}

  onModuleInit(): void {
    for (const { purpose, column } of Object.values(SLOTS)) {
      this.rules.register(purpose, (fileId, by) => this.mayRemove(column, fileId, by));
    }
  }

  private async mayRemove(
    column: 'logoFileId' | 'coverFileId',
    fileId: string,
    by: MemberPrincipal,
  ): Promise<boolean> {
    const used = await this.prisma.store.findMany({
      where: { [column]: fileId },
      select: { id: true },
    });
    for (const { id } of used) {
      try {
        await this.access.forStore(by, id, 'store.settings', { write: true });
      } catch (error) {
        if (error instanceof DomainError) return false;
        throw error;
      }
    }
    return true;
  }

  /**
   * `fileId` is the picture the staff member looked at: if the merchant replaced it meanwhile,
   * nothing is removed (409).
   */
  async remove(
    storeId: string,
    slot: StorePictureSlot,
    input: { fileId: string; reason: string },
    actor: Actor,
  ): Promise<StoreView> {
    this.takedown.requireStorage();
    const reason = cleanText(input.reason, 'reason', 3, 300);
    const { purpose, column } = SLOTS[slot];
    const objectKey = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM stores WHERE id = ${storeId}::uuid FOR NO KEY UPDATE`;
      const store = await tx.store.findUnique({
        where: { id: storeId },
        select: { logoFileId: true, coverFileId: true },
      });
      if (!store) throw storeNotFound();
      if (store[column] === null) {
        throw new DomainError(
          'NOT_FOUND',
          'STORE_PICTURE_NOT_FOUND',
          'This branch has no such picture.',
        );
      }
      if (store[column] !== input.fileId) {
        throw new DomainError(
          'CONFLICT',
          'STORE_PICTURE_CHANGED',
          'The picture changed. Look at it again.',
        );
      }
      const key = await this.takedown.markDeleted(
        tx,
        purpose,
        input.fileId,
        actor.principal.userId,
      );
      // The same file may be on other branches of the uploader: it goes from all of them.
      const using = await tx.store.findMany({
        where: { [column]: input.fileId },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      await tx.store.updateMany({
        where: { [column]: input.fileId },
        data: { [column]: null, version: { increment: 1 } },
      });
      for (const { id } of using) {
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: actor.principal.userId,
            action: 'merchant.store_picture_removed',
            resourceType: 'store',
            resourceId: id,
            requestId: actor.ctx.requestId ?? null,
            metadata: { slot, fileId: input.fileId, reason },
          },
          tx,
        );
      }
      return key;
    });
    if (objectKey) await this.takedown.removeBytes(objectKey);
    return this.stores.view(storeId);
  }
}
