import { Module } from '@nestjs/common';
import { TicketParties } from './application/ticket-parties.js';

/**
 * Public contract of the support module for other modules (AGENTS.md §2): read-only queries and
 * the names of its events. Importing it pulls in no use cases or controllers.
 */
@Module({ providers: [TicketParties], exports: [TicketParties] })
export class SupportQueriesModule {}

export { TicketParties, type TicketRequesterView } from './application/ticket-parties.js';
export {
  SUPPORT_TICKET_REPLIED,
  SUPPORT_TICKET_STATUS_CHANGED,
} from './application/ticket-records.js';
