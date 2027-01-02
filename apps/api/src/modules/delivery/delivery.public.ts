import { Module } from '@nestjs/common';
import { CourierAssignmentQueries } from './application/courier-assignment-queries.js';
import { DeliveryFigures } from './application/delivery-figures.js';

/** Public contract of the delivery module (AGENTS.md §2). */
export {
  type CancelledDelivery,
  type DeliveryIncidentSummary,
  type DeliverySummary,
  DeliveryService,
  type FeeOwnershipChange,
  type NewDeliveryInput,
} from './application/delivery.service.js';
export {
  type ArrivalDue,
  FulfilmentRegistry,
  type HandoverDetails,
  type OrderFulfilmentPort,
} from './application/fulfilment-port.js';
export { type CustomerPinView, DeliveryPinService } from './application/delivery-pin.service.js';
export { type ChatParty, CourierContactService } from './application/courier-contact.service.js';
export {
  CourierContactDto,
  DeliveryMessagesDto,
  DeliveryMessagesSeenDto,
  SendDeliveryMessageDto,
} from './presentation/courier-contact.dto.js';
export { DeliveryCoreModule } from './delivery-core.module.js';
export { TrackingService, type TrackingView } from './application/tracking.service.js';
export { RouteLineDto } from './presentation/route.dto.js';
export type { TrackingState } from './domain/tracking.js';
export type { DeliveryStatus } from './domain/delivery-state.js';

/** Read-only queries for other modules; importing it pulls in no delivery use cases. */
@Module({
  providers: [CourierAssignmentQueries, DeliveryFigures],
  exports: [CourierAssignmentQueries, DeliveryFigures],
})
export class DeliveryQueriesModule {}
export {
  CourierAssignmentQueries,
  type CourierFacts,
} from './application/courier-assignment-queries.js';
export { DeliveryFigures, type DeliveryTotals } from './application/delivery-figures.js';
