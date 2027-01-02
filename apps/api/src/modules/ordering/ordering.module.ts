import { GeoModule } from '../geo/geo.module.js';
import { AdminOrdersController } from './presentation/admin-orders.controller.js';
import { StaffOrders } from './application/staff-orders.js';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { DeliveryCoreModule } from '../delivery/delivery.public.js';
import { IdentityModule } from '../identity/identity.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { UnreadNotificationsModule } from '../notifications/notifications.public.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { ReportingModule } from '../reporting/reporting.public.js';
import { PromotionsCoreModule } from '../promotions/promotions.public.js';
import { CashBlockService } from './application/cash-block.service.js';
import { CashOrderLimits } from './application/cash-order-limits.service.js';
import { OrderReviewModule } from './application/order-review-port.js';
import { AdminCashBlockController } from './presentation/admin-cash-block.controller.js';
import { CustomerDirectoryService } from './application/customer-directory.service.js';
import { AdminCustomerDirectoryController } from './presentation/customer-directory.controller.js';
import { LaterOrderRules } from './application/later-order-rules.js';
import { CartService } from './application/cart.service.js';
import { CheckoutService } from './application/checkout.service.js';
import { OrderCashAnswer } from './application/order-cash-answer.js';
import { OrderCashAnswerController } from './presentation/order-cash-answer.controller.js';
import { OrderActions } from './application/order-actions.js';
import { OrderRevisions } from './application/order-revisions.js';
import { OrderFulfilmentAdapter } from './application/order-fulfilment.adapter.js';
import { OrderPaymentAdapter } from './application/order-payment.adapter.js';
import { OrderLifecycle } from './application/order-lifecycle.js';
import { OrderService } from './application/order.service.js';
import { OrderReceiptService } from './application/order-receipt.service.js';
import { ReorderService } from './application/reorder.service.js';
import { CartController } from './presentation/cart.controller.js';
import {
  CustomerOrderActionsController,
  MerchantOrdersController,
} from './presentation/order-actions.controller.js';
import { SalesQueries } from './application/sales-queries.js';
import { StoreSales } from './application/store-sales.js';
import { StoreSalesController } from './presentation/store-sales.controller.js';
import { OrdersController } from './presentation/orders.controller.js';
import { OrderingStaffWork } from './application/staff-work.js';

/**
 * Ordering (Phase 4: T-CART-001, T-ORDER-*). Owns: carts, cart_items, orders, order_items,
 * order_item_options, order_status_history.
 * Uses pricing for quotes, catalog for selections, customers for address snapshots and
 * inventory for reservations, always through their public contracts.
 */
@Module({
  imports: [
    ConfigurationCoreModule,
    IdentityModule,
    CustomersModule,
    CatalogModule,
    MerchantsModule,
    InventoryModule,
    PricingModule,
    PromotionsCoreModule,
    PaymentsModule,
    DeliveryCoreModule,
    GeoModule,
    OrderReviewModule,
    UnreadNotificationsModule,
    ReportingModule,
  ],
  controllers: [
    CartController,
    OrdersController,
    OrderCashAnswerController,
    CustomerOrderActionsController,
    MerchantOrdersController,
    StoreSalesController,
    AdminOrdersController,
    AdminCashBlockController,
    AdminCustomerDirectoryController,
  ],
  providers: [
    CartService,
    CheckoutService,
    OrderService,
    OrderReceiptService,
    ReorderService,
    OrderLifecycle,
    OrderFulfilmentAdapter,
    OrderPaymentAdapter,
    OrderActions,
    OrderCashAnswer,
    OrderRevisions,
    StaffOrders,
    SalesQueries,
    OrderingStaffWork,
    StoreSales,
    CashBlockService,
    CashOrderLimits,
    LaterOrderRules,
    CustomerDirectoryService,
  ],
  exports: [OrderLifecycle],
})
export class OrderingModule {}
