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
  FulfilmentRegistry,
  type HandoverDetails,
  type OrderFulfilmentPort,
} from './application/fulfilment-port.js';
export { type CustomerPinView, DeliveryPinService } from './application/delivery-pin.service.js';
export { DeliveryCoreModule } from './delivery-core.module.js';
export type { DeliveryStatus } from './domain/delivery-state.js';
