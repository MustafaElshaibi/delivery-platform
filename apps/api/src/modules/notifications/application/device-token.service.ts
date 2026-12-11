import { Injectable } from '@nestjs/common';
import type { ClientType, DevicePlatform } from '../../../generated/prisma/client.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { normalizeLocale, tokenHint } from '../domain/push.js';

export interface DeviceOwner {
  userId: string;
  app: ClientType;
  sessionId: string;
}

export interface RegisterDeviceInput {
  token: string;
  platform: DevicePlatform;
  locale?: string | undefined;
}

/** What the API returns: the token itself never leaves the server after registration. */
export interface DeviceTokenView {
  id: string;
  app: ClientType;
  platform: DevicePlatform;
  locale: string;
  tokenHint: string;
  lastSeenAt: Date;
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'DEVICE_TOKEN_NOT_FOUND', 'The device token was not found.');

const view = (row: {
  id: string;
  app: ClientType;
  platform: DevicePlatform;
  locale: string;
  token: string;
  lastSeenAt: Date;
}): DeviceTokenView => ({
  id: row.id,
  app: row.app,
  platform: row.platform,
  locale: row.locale,
  tokenHint: tokenHint(row.token),
  lastSeenAt: row.lastSeenAt,
});

/**
 * Push device tokens of the signed-in account (T-NOTIFY-003, ADR-0039). A token belongs to one
 * installation: registering a token that another account holds moves it to the caller (the
 * device changed hands), so the previous holder stops receiving the caller's notifications and
 * the caller's stop reaching them. Every revocation path of a session also revokes its tokens.
 */
@Injectable()
export class DeviceTokenService {
  constructor(private readonly prisma: PrismaService) {}

  /** Idempotent: the same token again refreshes it (and un-revokes it for the same holder). */
  async register(owner: DeviceOwner, input: RegisterDeviceInput): Promise<DeviceTokenView> {
    const data = {
      userId: owner.userId,
      app: owner.app,
      platform: input.platform,
      locale: normalizeLocale(input.locale),
      sessionId: owner.sessionId,
      lastSeenAt: new Date(),
      revokedAt: null,
      revokedReason: null,
    };
    const row = await this.prisma.deviceToken.upsert({
      where: { token: input.token },
      create: { token: input.token, ...data },
      update: data,
    });
    return view(row);
  }

  /** The app received a new token from the provider: replace the old one of this installation. */
  async refresh(owner: DeviceOwner, id: string, token: string): Promise<DeviceTokenView> {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.deviceToken.findFirst({
        where: { id, userId: owner.userId, app: owner.app, revokedAt: null },
      });
      if (!current) throw notFound();
      if (current.token === token) {
        return view(
          await tx.deviceToken.update({
            where: { id },
            data: { lastSeenAt: new Date(), sessionId: owner.sessionId },
          }),
        );
      }
      // The new token may already be registered (by this or another account): it moves here.
      const existing = await tx.deviceToken.findUnique({ where: { token } });
      if (existing && existing.id !== id) {
        await tx.deviceToken.update({
          where: { id: existing.id },
          data: { token: `moved:${existing.id}`, revokedAt: new Date(), revokedReason: 'REPLACED' },
        });
      }
      return view(
        await tx.deviceToken.update({
          where: { id },
          data: { token, lastSeenAt: new Date(), sessionId: owner.sessionId },
        }),
      );
    });
  }

  /** The caller's own token only; revoking it again is a no-op, another account's is 404. */
  async revoke(owner: DeviceOwner, id: string): Promise<void> {
    const row = await this.prisma.deviceToken.findFirst({
      where: { id, userId: owner.userId, app: owner.app },
      select: { id: true },
    });
    if (!row) throw notFound();
    await this.prisma.deviceToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'USER_REVOKED' },
    });
  }

  async list(owner: DeviceOwner): Promise<DeviceTokenView[]> {
    const rows = await this.prisma.deviceToken.findMany({
      where: { userId: owner.userId, app: owner.app, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
    });
    return rows.map(view);
  }
}
