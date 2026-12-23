import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { FileRemovalRules } from '../../files/files.public.js';
import { MembershipAccess, type MemberPrincipal } from './membership-access.js';

/**
 * A branch's logo or cover belongs to the branch, not to whoever uploaded it: removing the file
 * needs `store.settings` in every branch that shows it (the rule of product pictures,
 * ProductImageRemoval).
 */
@Injectable()
export class StoreImageRemoval implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rules: FileRemovalRules,
    private readonly access: MembershipAccess,
  ) {}

  onModuleInit(): void {
    this.rules.register('STORE_IMAGE', (fileId, by) => this.allows(fileId, by));
  }

  private async allows(fileId: string, by: MemberPrincipal): Promise<boolean> {
    const used = await this.prisma.store.findMany({
      where: { OR: [{ logoFileId: fileId }, { coverFileId: fileId }] },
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
}
