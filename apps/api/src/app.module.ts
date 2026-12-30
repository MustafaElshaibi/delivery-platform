import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from './config/config.module.js';
import { AuditLogModule } from './modules/audit-log/audit-log.module.js';
import { BannersModule } from './modules/banners/banners.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { FavouriteStoresModule } from './modules/customers/favourite-stores.module.js';
import { ClaimsModule } from './modules/claims/claims.module.js';
import { RetentionModule } from './modules/retention/retention.module.js';
import { ConfigurationModule } from './modules/configuration/configuration.module.js';
import { DeliveryModule } from './modules/delivery/delivery.module.js';
import { GeoModule } from './modules/geo/geo.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { AuthGuard, PermissionsGuard } from './modules/identity/presentation/auth.guards.js';
import { LedgerModule } from './modules/ledger/ledger.module.js';
import { MerchantsModule } from './modules/merchants/merchants.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { OrderingModule } from './modules/ordering/ordering.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { SettlementModule } from './modules/settlement/settlement.module.js';
import { OutgoingMoneyApiModule } from './modules/outgoing-money/outgoing-money-api.module.js';
import { SupportModule } from './modules/support/support.module.js';
import { ReviewsModule } from './modules/reviews/reviews.module.js';
import { ReportingModule } from './modules/reporting/reporting.module.js';
import { StaffChoicesModule } from './modules/staff-choices/staff-choices.module.js';
import { StaffOverviewModule } from './modules/staff-overview/staff-overview.module.js';
import { StoreDebtModule } from './modules/store-debt/store-debt.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';
import { PromotionsModule } from './modules/promotions/promotions.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { HealthController } from './platform/health/health.controller.js';
import { ResponseEnvelopeInterceptor } from './platform/http/envelope.js';
import { GlobalExceptionFilter } from './platform/http/global-exception.filter.js';
import { LoggingModule } from './platform/logging/logging.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { FailedJobsModule } from './platform/messaging/failed-jobs.module.js';
import {
  AccountRateLimitGuard,
  RateLimitGuard,
  RateLimitModule,
} from './platform/rate-limit/rate-limit.js';

/**
 * Root module of the HTTP API process (composition root).
 * Global guards run in this order: rate limit → authentication → permissions.
 */
import { CommunicationsAdminModule } from './modules/communications/communications-admin.module.js';
import { InsightsModule } from './modules/insights/insights.module.js';
import { FilesModule } from './modules/files/files.module.js';
@Module({
  imports: [
    ConfigModule,
    LoggingModule.forService('api'),
    PlatformModule,
    FailedJobsModule,
    RateLimitModule,
    IdentityModule,
    CustomersModule,
    GeoModule,
    LedgerModule,
    MerchantsModule,
    InventoryModule,
    CatalogModule,
    PricingModule,
    PromotionsModule,
    BannersModule,
    PaymentsModule,
    SettlementModule,
    StoreDebtModule,
    OutgoingMoneyApiModule,
    OrderingModule,
    DeliveryModule,
    ConfigurationModule,
    RealtimeModule,
    NotificationsModule,
    FilesModule,
    CommunicationsAdminModule,
    RetentionModule,
    SupportModule,
    ClaimsModule,
    ReviewsModule,
    InsightsModule,
    AuditLogModule,
    ReportingModule,
    StaffChoicesModule,
    StaffOverviewModule,
    FavouriteStoresModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useExisting: RateLimitGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_GUARD, useExisting: PermissionsGuard },
    { provide: APP_GUARD, useExisting: AccountRateLimitGuard },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
  ],
})
export class AppModule {}
