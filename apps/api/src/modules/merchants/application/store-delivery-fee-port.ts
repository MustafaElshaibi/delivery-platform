import { Injectable, Module } from '@nestjs/common';

/** A branch as it serves one delivery point: `serviceAreaId` is the area it does it by. */
export interface ServedBranch {
  storeId: string;
  merchantId: string;
  cityId: string;
  storeKind: string;
  location: { lat: number; lng: number };
  serviceAreaId: string;
}

/**
 * The delivery fee shown on a store card (T-PRICING-006). Fee rules belong to the pricing
 * module, which implements this and registers it at startup, so the dependency points one way
 * only (pricing → merchants).
 */
export interface StoreDeliveryFeePort {
  /** In minor units, by the rules a quote applies; a branch without a rule is absent. */
  deliveryFees(marketId: string, branches: readonly ServedBranch[]): Promise<Map<string, bigint>>;
}

@Injectable()
export class StoreDeliveryFeeRegistry {
  private port: StoreDeliveryFeePort | undefined;

  register(port: StoreDeliveryFeePort): void {
    this.port = port;
  }

  get(): StoreDeliveryFeePort {
    if (!this.port) throw new Error('No StoreDeliveryFeePort registered (pricing module missing)');
    return this.port;
  }
}

@Module({ providers: [StoreDeliveryFeeRegistry], exports: [StoreDeliveryFeeRegistry] })
export class StoreDeliveryFeeModule {}
