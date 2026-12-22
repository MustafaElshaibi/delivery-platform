import { Injectable, Module } from '@nestjs/common';

export interface OrderReviewSummary {
  canReview: boolean;
  reviewed: boolean;
}

/**
 * Whether an order can be reviewed, for the order view (T-REVIEW-001). Reviews belong to the
 * reviews module, which implements this and registers it at startup (reviews → ordering only).
 */
export interface OrderReviewPort {
  summary(orderId: string, customerId: string): Promise<OrderReviewSummary>;
}

@Injectable()
export class OrderReviewRegistry {
  private port: OrderReviewPort | undefined;

  register(port: OrderReviewPort): void {
    this.port = port;
  }

  get(): OrderReviewPort {
    if (!this.port) throw new Error('No OrderReviewPort registered (reviews module missing)');
    return this.port;
  }
}

@Module({ providers: [OrderReviewRegistry], exports: [OrderReviewRegistry] })
export class OrderReviewModule {}
