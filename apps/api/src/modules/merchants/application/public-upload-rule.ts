import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { FileUploadRules } from '../../files/files.public.js';

const PICTURES = ['PRODUCT_IMAGE', 'STORE_LOGO', 'STORE_COVER'] as const;

/**
 * Product pictures and store logos and covers are public at their address, so an account that
 * only belongs to merchants not (yet) approved cannot upload one (T-MERCHANT-009). Verification
 * documents are private and stay allowed.
 */
@Injectable()
export class PublicUploadRule implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rules: FileUploadRules,
  ) {}

  onModuleInit(): void {
    for (const purpose of PICTURES) {
      this.rules.register(purpose, (principal) => this.requireApproved(principal.userId));
    }
  }

  private async requireApproved(userId: string): Promise<void> {
    const memberships = await this.prisma.merchantMember.findMany({
      where: { userId, status: 'ACTIVE' },
      select: { merchant: { select: { status: true } } },
    });
    const approved = (status: string) => status === 'ACTIVE' || status === 'SUSPENDED';
    if (memberships.length && !memberships.some((m) => approved(m.merchant.status))) {
      throw new DomainError(
        'FORBIDDEN',
        'MERCHANT_NOT_ACTIVE',
        'Pictures can be added after the merchant is approved.',
      );
    }
  }
}
