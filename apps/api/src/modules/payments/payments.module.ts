import { PinoLogger } from 'nestjs-pino';
import { Module } from '@nestjs/common';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { IdentityModule } from '../identity/identity.module.js';
import { FilesModule } from '../files/files.public.js';
import { OutgoingMoneyModule } from '../outgoing-money/outgoing-money.public.js';
import { keyRing } from '../../common/security/key-rings.js';
import { RefundOutgoingWaiting } from './infrastructure/refund-outgoing-waiting.js';
import { OfficeCashService } from './application/office-cash.service.js';
import { AdminOfficeCashController } from './presentation/admin-office-cash.controller.js';
import { CashRefundsService } from './application/cash-refunds.service.js';
import { AdminCashRefundsController } from './presentation/admin-cash-refunds.controller.js';
import { CashAnswerService } from './application/cash-answers.service.js';
import { AdminCashAnswersController } from './presentation/admin-cash-answers.controller.js';
import { CashPostingsService } from './application/cash-postings.service.js';
import { CashHandInService } from './application/cash-hand-in.service.js';
import { CashReviewService } from './application/cash-review.service.js';
import { OnlinePaymentsService } from './application/online-payments.service.js';
import { OnlinePostingsService } from './application/online-postings.service.js';
import { RefundBackfillService } from './application/refund-backfill.service.js';
import { RefundExecutionService } from './application/refund-execution.service.js';
import { RefundPostingsService } from './application/refund-postings.service.js';
import { RefundRequestsService } from './application/refund-requests.service.js';
import { RefundsService } from './application/refunds.service.js';
import { PaymentCaseService } from './application/payment-cases.service.js';
import { ReconciliationService } from './application/reconciliation.service.js';
import { AdminPaymentCasesController } from './presentation/admin-payment-cases.controller.js';
import { AdminRefundsController } from './presentation/admin-refunds.controller.js';
import { OrderPaymentRegistry } from './application/order-payment.port.js';
import { PaymentDeadlineService } from './application/payment-deadline.service.js';
import { CustomerPaymentController } from './presentation/customer-payment.controller.js';
import { PaymentsService } from './application/payments.service.js';
import { CaptureFeeFollowUpService } from './application/capture-fee-followup.service.js';
import { ProviderFeeService } from './application/provider-fee.service.js';
import { PAYMENT_PROVIDER } from './application/payment-provider.token.js';
import { FakeSandboxPaymentAdapter } from './infrastructure/fake-sandbox-payment.adapter.js';
import { PaymentRegistryService } from './application/payment-registry.service.js';
import { PrismaService } from '../../platform/database/prisma.service.js';
import { RegistryStripeCredentials } from './infrastructure/stripe/stripe-credentials.db.js';
import { createStripeGateway } from './infrastructure/stripe/stripe-gateway.js';
import { StripePaymentAdapter } from './infrastructure/stripe/stripe-payment.adapter.js';
import { PaymentReturnController } from './presentation/payment-return.controller.js';
import { PaymentWebhooksController } from './presentation/payment-webhooks.controller.js';
import { WebhookInboxService } from './application/webhook-inbox.service.js';
import { WebhookApplyService } from './application/webhook-apply.service.js';
import { WebhookVerifierRegistry } from './application/webhook-verifier.registry.js';
import { WebhookAdaptersBootstrap } from './infrastructure/webhook-adapters.bootstrap.js';
import { WebhookPayloadRetention } from './infrastructure/webhook-payload-retention.js';
import { AdminPaymentProvidersController } from './presentation/admin-payment-providers.controller.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { PaymentsStaffWork } from './application/staff-work.js';

/**
 * Payments (T-PAY-CASH-001, D-005, D-018). Owns: payments,
 * customer_cash_answers and their reviews and office_cash_records (office and courier cash). Cash obligations now; online payments
 * behind provider interfaces once a provider is approved (D-018a). Cash custody postings to the
 * ledger (T-PAY-CASH-003) through CashPostingsService.
 */
@Module({
  imports: [
    LedgerModule,
    GeoModule,
    ConfigurationCoreModule,
    FilesModule,
    OutgoingMoneyModule,
    IdentityModule,
    OrderingQueriesModule,
  ],
  controllers: [
    AdminCashAnswersController,
    AdminCashRefundsController,
    AdminOfficeCashController,
    AdminPaymentCasesController,
    AdminPaymentProvidersController,
    AdminRefundsController,
    CustomerPaymentController,
    PaymentReturnController,
    PaymentWebhooksController,
  ],
  providers: [
    PaymentRegistryService,
    PaymentsService,
    CashPostingsService,
    CashReviewService,
    CashHandInService,
    CashAnswerService,
    OfficeCashService,
    OrderPaymentRegistry,
    OnlinePostingsService,
    ProviderFeeService,
    CaptureFeeFollowUpService,
    RefundPostingsService,
    RefundsService,
    RefundExecutionService,
    RefundRequestsService,
    CashRefundsService,
    RefundBackfillService,
    OnlinePaymentsService,
    PaymentDeadlineService,
    WebhookVerifierRegistry,
    WebhookInboxService,
    WebhookApplyService,
    WebhookAdaptersBootstrap,
    WebhookPayloadRetention,
    ReconciliationService,
    PaymentCaseService,
    RefundOutgoingWaiting,
    PaymentsStaffWork,
    {
      provide: PAYMENT_PROVIDER,
      inject: [APP_ENV, PrismaService, PinoLogger],
      useFactory: (env: AppEnv, prisma: PrismaService, logger: PinoLogger) => {
        if (env.PAYMENT_PROVIDER === 'fake-sandbox') return new FakeSandboxPaymentAdapter(env);
        if (
          env.PAYMENT_PROVIDER === 'stripe' &&
          StripePaymentAdapter.registrationAllowed(env.NODE_ENV, env.PAYMENTS_PRODUCTION_ENABLED)
        ) {
          return new StripePaymentAdapter(
            new RegistryStripeCredentials(
              prisma,
              keyRing(env, 'communication-credentials'),
              logger,
            ),
            (key) => createStripeGateway(key),
            { nodeEnv: env.NODE_ENV, productionEnabled: env.PAYMENTS_PRODUCTION_ENABLED },
          );
        }
        return null;
      },
    },
  ],
  exports: [
    CashRefundsService,
    PaymentsService,
    CashAnswerService,
    CashPostingsService,
    CashReviewService,
    CashHandInService,
    PAYMENT_PROVIDER,
    PaymentRegistryService,
    OrderPaymentRegistry,
    OnlinePaymentsService,
    OnlinePostingsService,
    CaptureFeeFollowUpService,
    RefundsService,
    RefundExecutionService,
    RefundRequestsService,
    RefundBackfillService,
    PaymentDeadlineService,
    WebhookVerifierRegistry,
    WebhookApplyService,
    ReconciliationService,
  ],
})
export class PaymentsModule {}
