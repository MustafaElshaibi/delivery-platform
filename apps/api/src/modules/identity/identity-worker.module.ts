import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { CommunicationsModule } from '../communications/communications.public.js';
import { VerificationCodeSender } from './infrastructure/verification-code.sender.js';

/** Worker-side identity handlers: sends verification codes through the communications module. */
@Module({
  imports: [WorkerMessagingModule, CommunicationsModule],
  providers: [VerificationCodeSender],
})
export class IdentityWorkerModule {}
