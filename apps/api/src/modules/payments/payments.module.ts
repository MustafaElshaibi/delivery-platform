import { Module } from '@nestjs/common';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { CashPostingsService } from './application/cash-postings.service.js';
import { CashReviewService } from './application/cash-review.service.js';
import { PaymentsService } from './application/payments.service.js';
import { PAYMENT_PROVIDER } from './application/payment-provider.token.js';
import { FakeSandboxPaymentAdapter } from './infrastructure/fake-sandbox-payment.adapter.js';
import { PaymentRegistryService } from './application/payment-registry.service.js';
import { AdminPaymentProvidersController } from './presentation/admin-payment-providers.controller.js';

/**
 * Payments (T-PAY-CASH-001, D-005, D-018). Owns: payments. Cash obligations now; online payments
 * behind provider interfaces once a provider is approved (D-018a). Cash custody postings to the
 * ledger (T-PAY-CASH-003) through CashPostingsService.
 */
@Module({
  imports: [LedgerModule, GeoModule],
  controllers: [AdminPaymentProvidersController],
  providers: [
    PaymentRegistryService,
    PaymentsService,
    CashPostingsService,
    CashReviewService,
    {
      provide: PAYMENT_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) =>
        env.PAYMENT_PROVIDER === 'fake-sandbox' ? new FakeSandboxPaymentAdapter(env) : null,
    },
  ],
  exports: [
    PaymentsService,
    CashPostingsService,
    CashReviewService,
    PAYMENT_PROVIDER,
    PaymentRegistryService,
  ],
})
export class PaymentsModule {}
