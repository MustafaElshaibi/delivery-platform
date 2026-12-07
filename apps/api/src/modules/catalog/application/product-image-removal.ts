import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { FileRemovalRules } from '../../files/files.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';

/**
 * A picture on a product belongs to the branch's menu, not to whoever uploaded it (T-SEC-001):
 * removing it needs `catalog.manage` in every branch whose product shows it. A removed member,
 * or one moved to another branch, keeps no power over it.
 */
@Injectable()
export class ProductImageRemoval implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rules: FileRemovalRules,
    private readonly access: MembershipAccess,
  ) {}

  onModuleInit(): void {
    this.rules.register('PRODUCT_IMAGE', (fileId, userId) => this.allows(fileId, userId));
  }

  private async allows(fileId: string, userId: string): Promise<boolean> {
    const used = await this.prisma.product.findMany({
      where: { imageFileId: fileId, deletedAt: null },
      select: { storeId: true },
      distinct: ['storeId'],
    });
    for (const { storeId } of used) {
      try {
        await this.access.forStore(userId, storeId, 'catalog.manage', { write: true });
      } catch (error) {
        if (error instanceof DomainError) return false;
        throw error;
      }
    }
    return true;
  }
}
