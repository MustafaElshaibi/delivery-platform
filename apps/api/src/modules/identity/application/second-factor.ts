import { Inject, Injectable, Module } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { hasPlatformRole, type Role } from '../domain/permissions.js';

/**
 * Whether an account owns a merchant (D-061a). Membership belongs to the merchants module, which
 * implements this and registers it at startup, so identity never imports merchants. Read on
 * every check: becoming or ceasing to be an owner takes effect on the next request.
 */
export interface MerchantOwnershipPort {
  isMerchantOwner(userId: string, db: TransactionClient): Promise<boolean>;
}

@Injectable()
export class MerchantOwnershipRegistry {
  private port: MerchantOwnershipPort | undefined;

  register(port: MerchantOwnershipPort): void {
    this.port = port;
  }

  /** Fails closed: without the merchants module nothing can say that someone is not an owner. */
  get(): MerchantOwnershipPort {
    if (!this.port) throw new Error('No MerchantOwnershipPort registered (merchants missing)');
    return this.port;
  }
}

@Module({ providers: [MerchantOwnershipRegistry], exports: [MerchantOwnershipRegistry] })
export class MerchantOwnershipModule {}

/** Who must have a second factor: platform staff (D-002) and merchant owners (D-061a). */
@Injectable()
export class SecondFactorPolicy {
  constructor(
    private readonly ownership: MerchantOwnershipRegistry,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  requiredForStaff(roles: readonly Role[]): boolean {
    return this.env.ADMIN_MFA_REQUIRED && hasPlatformRole(roles);
  }

  async requiredForOwner(userId: string, db: TransactionClient): Promise<boolean> {
    if (!this.env.MERCHANT_OWNER_MFA_REQUIRED) return false;
    return this.ownership.get().isMerchantOwner(userId, db);
  }

  /** For the account as a whole, whatever the application: whether it may not turn it off. */
  async requiredFor(userId: string, roles: readonly Role[], db: TransactionClient) {
    return this.requiredForStaff(roles) || (await this.requiredForOwner(userId, db));
  }
}
