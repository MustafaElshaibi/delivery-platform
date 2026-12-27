import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { IdentityModule } from '../identity/identity.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { AccrualBackfillService } from './application/accrual-backfill.service.js';
import { AccrualPostingService } from './application/accrual-posting.service.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { CashHandInsService } from './application/cash-hand-ins.service.js';
import { CompensationService } from './application/compensation.service.js';
import { CourierAdditionRulesService } from './application/courier-addition-rules.service.js';
import { CourierAdditionsService } from './application/courier-additions.service.js';
import { CourierCashService } from './application/courier-cash.service.js';
import { CourierDirectoryService } from './application/courier-directory.service.js';
import { CourierDeliveryService } from './application/courier-delivery.service.js';
import { CourierWorkService } from './application/courier-work.service.js';
import { CourierService } from './application/courier.service.js';
import { CustodyTransferService } from './application/custody-transfer.service.js';
import { DispatchMapService } from './application/dispatch-map.service.js';
import { IncidentEvidenceService } from './application/incident-evidence.service.js';
import { IncidentService } from './application/incident.service.js';
import { LedgerCourierDirectory } from './application/ledger-courier-directory.js';
import { MerchantCourierService } from './application/merchant-courier.service.js';
import { OwnChangeService } from './application/own-change.service.js';
import {
  AdminOwnChangeController,
  CourierOwnChangeController,
} from './presentation/own-change.controller.js';
import { PayoutRulesService } from './application/payout-rules.service.js';
import { DeliveryCoreModule } from './delivery-core.module.js';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { AdminCourierAdditionsController } from './presentation/courier-additions.controller.js';
import { AdminCompensationController } from './presentation/compensation.controller.js';
import {
  AdminCouriersController,
  CourierApplicationController,
  CourierSelfController,
} from './presentation/courier.controllers.js';
import {
  CourierNominationsController,
  MerchantCouriersController,
} from './presentation/merchant-couriers.controller.js';
import { AdminDispatchMapController } from './presentation/dispatch-map.controller.js';
import { AdminPayoutRulesController } from './presentation/admin-payout-rules.controller.js';
import {
  AdminCashReconciliationController,
  AdminCourierCashController,
} from './presentation/courier-cash.controller.js';
import { AdminCashHandInsController } from './presentation/admin-cash-hand-ins.controller.js';
import { CourierMyCashController } from './presentation/courier-my-cash.controller.js';
import { AdminCourierDirectoryController } from './presentation/courier-directory.controller.js';
import { CourierDeliveriesController } from './presentation/courier-deliveries.controller.js';
import {
  CourierEarningsController,
  CourierOffersController,
} from './presentation/courier-offers.controller.js';
import {
  AdminDeliveriesController,
  MerchantReturnsController,
} from './presentation/incidents.controller.js';
import {
  AdminIncidentEvidenceController,
  CourierIncidentEvidenceController,
} from './presentation/incident-evidence.controller.js';
import { ReportingModule } from '../reporting/reporting.module.js';
import { CashDocuments } from './application/cash-documents.service.js';
import { DeliveryStaffWork } from './application/staff-work.js';

/**
 * Delivery (Phase 6: T-DELIVERY-*, D-008, D-009, D-014, D-022, D-023). Owns: courier_profiles,
 * courier_locations, courier_location_pings; deliveries and offers through DeliveryCoreModule.
 * Public contract: delivery.public.ts.
 */
@Module({
  imports: [
    IdentityModule,
    FilesModule,
    GeoModule,
    MerchantsModule,
    InventoryModule,
    PaymentsModule,
    LedgerModule,
    OrderingQueriesModule,
    DeliveryCoreModule,
    ConfigurationCoreModule,
    ReportingModule,
  ],
  controllers: [
    CourierApplicationController,
    CourierSelfController,
    AdminCouriersController,
    MerchantCouriersController,
    CourierNominationsController,
    AdminCourierDirectoryController,
    CourierOffersController,
    CourierEarningsController,
    CourierDeliveriesController,
    AdminDeliveriesController,
    AdminDispatchMapController,
    MerchantReturnsController,
    AdminCourierCashController,
    AdminOwnChangeController,
    CourierOwnChangeController,
    AdminCashReconciliationController,
    AdminCashHandInsController,
    CourierMyCashController,
    AdminPayoutRulesController,
    AdminCompensationController,
    AdminCourierAdditionsController,
    CourierIncidentEvidenceController,
    AdminIncidentEvidenceController,
  ],
  providers: [
    CashDocuments,
    AccrualPostingService,
    AccrualBackfillService,
    CourierService,
    MerchantCourierService,
    CourierWorkService,
    CourierDeliveryService,
    IncidentService,
    IncidentEvidenceService,
    CustodyTransferService,
    DispatchMapService,
    CourierCashService,
    CashHandInsService,
    PayoutRulesService,
    OwnChangeService,
    CompensationService,
    CourierAdditionRulesService,
    CourierAdditionsService,
    CourierDirectoryService,
    LedgerCourierDirectory,
    DeliveryStaffWork,
  ],
  exports: [CourierService],
})
export class DeliveryModule {}
