import { Module } from '@nestjs/common';
import { PaymentsService } from './application/payments.service.js';

/**
 * Payments (T-PAY-CASH-001, D-005, D-018). Owns: payments. Cash obligations now; online payments
 * behind provider interfaces once a provider is approved (D-018a).
 */
@Module({
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
