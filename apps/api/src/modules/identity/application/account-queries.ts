import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { type ClientTypeValue, mayUseClient } from '../domain/client-policy.js';
import { type PermissionValue, permissionsForSession } from '../domain/permissions.js';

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
    email: string | null;
    displayName: string;
    createdAt: Date;
  } | null> {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: {
        phone: true,
        phoneVerifiedAt: true,
        email: true,
        displayName: true,
        createdAt: true,
      },
    });
    return user
      ? {
          phone: user.phone,
          phoneVerified: user.phoneVerifiedAt !== null,
          email: user.email,
          displayName: user.displayName,
          createdAt: user.createdAt,
        }
      : null;
  }

  /** Names and phone numbers for a staff list (one query). */
  async people(
    userIds: readonly string[],
  ): Promise<Map<string, { displayName: string; phone: string | null }>> {
    const rows = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(userIds)] } },
      select: { id: true, displayName: true, phone: true },
    });
    return new Map(rows.map((r) => [r.id, { displayName: r.displayName, phone: r.phone }]));
  }

  /** Whether an active staff account holds a permission in the admin console. */
  async staffHolds(
    userId: string,
    permission: PermissionValue,
    db: TransactionClient = this.prisma,
  ): Promise<boolean> {
    const roles = await this.activeRoles(userId, db);
    return roles !== null && permissionsForSession(roles, 'ADMIN_WEB').has(permission);
  }

  /** Whether an active account can sign in to an application (DC-002). */
  async mayUseApp(
    userId: string,
    client: ClientTypeValue,
    db: TransactionClient = this.prisma,
  ): Promise<boolean> {
    const roles = await this.activeRoles(userId, db);
    return roles !== null && mayUseClient(client, roles);
  }

  private async activeRoles(userId: string, db: TransactionClient) {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { status: true, roles: { select: { role: true } } },
    });
    return user?.status === 'ACTIVE' ? user.roles.map((r) => r.role) : null;
  }
}
