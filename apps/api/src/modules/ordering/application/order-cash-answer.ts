import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { type CashAnswerKind, CashAnswerService } from '../../payments/payments.public.js';
import { OrderService, type OrderView } from './order.service.js';

export interface CashAnswerInput {
  answer: CashAnswerKind;
  recordedMinor: string;
  customerAmountMinor?: string | null;
}

/** The customer's answer about the recorded cash of their own order (T-PAY-CASH-005). */
@Injectable()
export class OrderCashAnswer {
  constructor(
    private readonly orders: OrderService,
    private readonly idempotency: IdempotencyService,
    private readonly answers: CashAnswerService,
  ) {}

  async answer(
    customerId: string,
    orderId: string,
    input: CashAnswerInput,
    key: string,
  ): Promise<{ status: number; body: OrderView; replayed: boolean }> {
    // Ownership first: another customer's order is 404, whatever the body says.
    await this.orders.ensureOwn(orderId, customerId);
    return this.idempotency
      .execute<OrderView>(
        {
          scope: `user:${customerId}`,
          operation: `POST /api/v1/orders/${orderId}/cash-answer`,
          key,
          requestHash: hashRequest(input),
        },
        async (tx) => {
          // Lock order: order → payment (the answer locks the payment).
          await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
          await this.answers.answer(tx, {
            orderId,
            customerId,
            answer: input.answer,
            seenRecordedMinor: BigInt(input.recordedMinor),
            customerAmountMinor:
              input.customerAmountMinor === null || input.customerAmountMinor === undefined
                ? null
                : BigInt(input.customerAmountMinor),
          });
          return { status: 200, body: await this.orders.view(orderId, customerId, tx) };
        },
      )
      .catch((error: unknown) => {
        // The unique payment row: a concurrent answer under another key.
        if ((error as { code?: string }).code === 'P2002') {
          throw new DomainError(
            'CONFLICT',
            'CASH_ALREADY_ANSWERED',
            'You already answered about this payment.',
          );
        }
        throw error;
      });
  }
}
