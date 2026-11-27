import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module.js';
import { CashPostingsService } from './application/cash-postings.service.js';
import { CashReviewService } from './application/cash-review.service.js';
import { PaymentsService } from './application/payments.service.js';

/**
 * Payments (T-PAY-CASH-001, D-005, D-018). Owns: payments. Cash obligations now; online payments
 * behind provider interfaces once a provider is approved (D-018a). Cash custody postings to the
 * ledger (T-PAY-CASH-003) through CashPostingsService.
 */
@Module({
  imports: [LedgerModule],
  providers: [PaymentsService, CashPostingsService, CashReviewService],
  exports: [PaymentsService, CashPostingsService, CashReviewService],
})
export class PaymentsModule {}
