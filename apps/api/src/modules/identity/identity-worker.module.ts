import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { CommunicationsModule } from '../communications/communications.public.js';
import { AccountEmailSenders } from './infrastructure/account-email.senders.js';
import { RecipientMarketsModule } from './recipient-markets.module.js';
import { VerificationCodeSender } from './infrastructure/verification-code.sender.js';

/** Worker-side identity handlers: codes and account emails go through the communications module. */
@Module({
  imports: [WorkerMessagingModule, CommunicationsModule, RecipientMarketsModule],
  providers: [VerificationCodeSender, AccountEmailSenders],
})
export class IdentityWorkerModule {}
