import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { CommunicationsModule } from '../communications/communications.public.js';
import { MerchantInvitationEmailSender } from './infrastructure/invitation-email.sender.js';

/** Worker-side merchant handlers: invitation emails. */
@Module({
  imports: [WorkerMessagingModule, CommunicationsModule],
  providers: [MerchantInvitationEmailSender],
})
export class MerchantsWorkerModule {}
