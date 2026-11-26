import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

/** Account facts other modules need (ordering: D-021 verified phone, contact phone fallback). */
@Injectable()
export class AccountQueries {
  constructor(private readonly prisma: PrismaService) {}

  async contact(
    userId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{
    phone: string | null;
    phoneVerified: boolean;
    displayName: string;
    createdAt: Date;
  } | null> {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { phone: true, phoneVerifiedAt: true, displayName: true, createdAt: true },
    });
    return user
      ? {
          phone: user.phone,
          phoneVerified: user.phoneVerifiedAt !== null,
          displayName: user.displayName,
          createdAt: user.createdAt,
        }
      : null;
  }
}
