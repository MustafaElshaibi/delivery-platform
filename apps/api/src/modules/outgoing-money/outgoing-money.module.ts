import { Module } from '@nestjs/common';
import { DatabaseIdentityReader } from './application/database-identity.reader.js';
import { OutgoingMoneyGate } from './application/outgoing-money-gate.service.js';
import { OutgoingMoneyService } from './application/outgoing-money.service.js';
import { OutgoingMoneyWaitingRegistry } from './application/waiting-work.registry.js';

const SERVICES = [OutgoingMoneyGate, OutgoingMoneyService, OutgoingMoneyWaitingRegistry];

/**
 * The hold on outgoing provider money (ADR-0043). Owns outgoing_money_holds,
 * outgoing_money_release_proposals and confirmed_database_identities. Imports no business module:
 * payments and settlement ask its gate, and register what is waiting.
 */
@Module({
  providers: [DatabaseIdentityReader, ...SERVICES],
  exports: [...SERVICES],
})
export class OutgoingMoneyModule {}
