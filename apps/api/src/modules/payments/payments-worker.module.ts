import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { PaymentsModule } from './payments.module.js';
import {
  AttemptExpireHandler,
  AttemptSyncHandler,
  PaymentDeadlineConsumer,
  PaymentDeadlineScheduler,
  PaymentDeadlineSweeper,
} from './infrastructure/payment-deadlines.js';
import { PaymentRefundSweeper } from './infrastructure/payment-refund-sweeper.js';
import { RefundExecuteHandler } from './infrastructure/refund-execute.handler.js';
import { PaymentWebhookSweeper } from './infrastructure/payment-webhook-sweeper.js';
import { WebhookApplyHandler } from './infrastructure/webhook-apply.handler.js';

/**
 * Worker-side payments (T-PAYMENT-001): the payment-deadline jobs and sweep, provider session
 * expiry and the provider status read. Provider calls run here, never inside a transaction.
 */
@Module({
  imports: [WorkerMessagingModule, PaymentsModule, ConfigurationCoreModule],
  providers: [
    PaymentDeadlineScheduler,
    PaymentDeadlineConsumer,
    PaymentDeadlineSweeper,
    AttemptExpireHandler,
    AttemptSyncHandler,
    WebhookApplyHandler,
    PaymentWebhookSweeper,
    RefundExecuteHandler,
    PaymentRefundSweeper,
  ],
})
export class PaymentsWorkerModule {}
