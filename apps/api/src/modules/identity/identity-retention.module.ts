import { Module } from '@nestjs/common';
import { MessageAddressRetention } from './infrastructure/message-address-retention.js';

/** Registers the message address purge in both the API and the worker (T-OPS-006). */
@Module({ providers: [MessageAddressRetention] })
export class IdentityRetentionModule {}
