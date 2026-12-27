import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantOwnershipModule } from '../identity/identity.public.js';
import { MerchantDocumentService } from './application/merchant-document.service.js';
import { MerchantApplicationService } from './application/merchant-application.service.js';
import { PublicUploadRule } from './application/public-upload-rule.js';
import { MerchantApplicationsController } from './presentation/merchant-applications.controller.js';
import { MerchantAdminService } from './application/merchant-admin.service.js';
import { MerchantPortalService } from './application/merchant-portal.service.js';
import { LaterOrders } from './application/later-orders.service.js';
import { MembershipAccess } from './application/membership-access.js';
import { MerchantQueries } from './application/merchant-queries.js';
import { PublicStores } from './application/public-stores.js';
import { StoreCourierRegistry } from './application/store-courier-port.js';
import { MembershipService } from './application/membership.service.js';
import { StoreDeliveryFeeModule } from './application/store-delivery-fee-port.js';
import { StoreRatingModule } from './application/store-rating-port.js';
import { StoreService } from './application/store.service.js';
import { StorePictures } from './application/store-pictures.service.js';
import { StoreTypeQueries } from './application/store-types.queries.js';
import { StoreTypesAdminService } from './application/store-types-admin.service.js';
import { AdminStoreTypesController } from './presentation/admin-store-types.controller.js';
import { PublicStoreTypesController } from './presentation/public-stores.controller.js';
import { StoreCoverageService } from './application/store-coverage.service.js';
import { AdminMerchantsController } from './presentation/admin-merchants.controller.js';
import { MerchantInvitationsController } from './presentation/invitations.controller.js';
import { MerchantPortalController } from './presentation/merchant-portal.controller.js';
import { PublicStoresController } from './presentation/public-stores.controller.js';
import { MerchantsStaffWork } from './application/staff-work.js';

/**
 * Merchants & branches (T-MERCHANT-001…004, T-AUTH-006, D-022, ADR-0011). Owns: merchants,
 * stores, store_hours, store_closures, merchant_members, merchant_member_stores,
 * merchant_invitations,
 * merchant_documents, merchant_applications, store_types, store_type_markets. Public contract: MembershipAccess and StoreService (merchants.public.ts).
 */
@Module({
  imports: [
    ConfigurationCoreModule,
    IdentityModule,
    MerchantOwnershipModule,
    GeoModule,
    FilesModule,
    StoreRatingModule,
    StoreDeliveryFeeModule,
  ],
  controllers: [
    MerchantApplicationsController,
    AdminMerchantsController,
    MerchantPortalController,
    MerchantInvitationsController,
    PublicStoresController,
    PublicStoreTypesController,
    AdminStoreTypesController,
  ],
  providers: [
    MembershipAccess,
    MembershipService,
    StoreService,
    StorePictures,
    StoreTypeQueries,
    StoreTypesAdminService,
    MerchantAdminService,
    MerchantApplicationService,
    PublicUploadRule,
    MerchantPortalService,
    MerchantQueries,
    PublicStores,
    StoreCoverageService,
    MerchantDocumentService,
    StoreCourierRegistry,
    LaterOrders,
    MerchantsStaffWork,
  ],
  exports: [
    LaterOrders,
    MembershipAccess,
    StoreService,
    StoreTypeQueries,
    MerchantQueries,
    PublicStores,
    StoreCoverageService,
    StoreCourierRegistry,
  ],
})
export class MerchantsModule {}
