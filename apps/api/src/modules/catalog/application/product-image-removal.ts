import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { FileRemovalRules, FileTakedown } from '../../files/files.public.js';
import { MembershipAccess, type MemberPrincipal } from '../../merchants/merchants.public.js';
import type { Actor } from './catalog.service.js';

/**
 * A picture on a product belongs to the branch's menu, not to whoever uploaded it (T-SEC-001):
 * removing it needs `catalog.manage` in every branch whose product shows it. A removed member,
 * or one moved to another branch, keeps no power over it.
 * Platform staff take down a picture that breaks the rules, with a reason (T-MERCHANT-010), as they
 * do a branch's logo or cover.
 */
@Injectable()
export class ProductImageRemoval implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rules: FileRemovalRules,
    private readonly takedown: FileTakedown,
    private readonly access: MembershipAccess,
    private readonly audit: AuditLogService,
  ) {}

  onModuleInit(): void {
    this.rules.register('PRODUCT_IMAGE', (fileId, by) => this.allows(fileId, by));
  }

  private async allows(fileId: string, by: MemberPrincipal): Promise<boolean> {
    const used = await this.prisma.product.findMany({
      where: { imageFileId: fileId, deletedAt: null },
      select: { storeId: true },
      distinct: ['storeId'],
    });
    for (const { storeId } of used) {
      try {
        await this.access.forStore(by, storeId, 'catalog.manage', { write: true });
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
    productId: string,
    input: { fileId: string; reason: string },
    actor: Actor,
  ): Promise<void> {
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 300) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'A reason is required.', [
        { field: 'reason', issue: '3–300 characters' },
      ]);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM products WHERE id = ${productId}::uuid FOR NO KEY UPDATE`;
      const product = await tx.product.findFirst({
        where: { id: productId, storeId, deletedAt: null },
        select: { imageFileId: true },
      });
      if (!product) throw new DomainError('NOT_FOUND', 'PRODUCT_NOT_FOUND', 'Product not found.');
      if (product.imageFileId === null) {
        throw new DomainError(
          'NOT_FOUND',
          'PRODUCT_PICTURE_NOT_FOUND',
          'This product has no picture.',
        );
      }
      if (product.imageFileId !== input.fileId) {
        throw new DomainError(
          'CONFLICT',
          'PRODUCT_PICTURE_CHANGED',
          'The picture changed. Look at it again.',
        );
      }
      await this.takedown.markDeleted(tx, 'PRODUCT_IMAGE', input.fileId, actor.principal.userId);
      // The same file may be on other products of the uploader: it goes from all of them.
      const using = await tx.product.findMany({
        where: { imageFileId: input.fileId },
        select: { id: true, storeId: true },
        orderBy: { id: 'asc' },
      });
      await tx.product.updateMany({
        where: { imageFileId: input.fileId },
        data: { imageFileId: null, version: { increment: 1 } },
      });
      for (const p of using) {
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: actor.principal.userId,
            action: 'catalog.product_picture_removed',
            resourceType: 'product',
            resourceId: p.id,
            requestId: actor.ctx.requestId ?? null,
            metadata: { storeId: p.storeId, fileId: input.fileId, reason },
          },
          tx,
        );
      }
    });
  }
}
