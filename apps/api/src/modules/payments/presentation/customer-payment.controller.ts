import { Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { ApiError } from '../../../platform/http/api-error.js';
import { ErrorCode } from '../../../platform/http/error-codes.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { OnlinePaymentsService } from '../application/online-payments.service.js';
import { CheckoutSessionDto, OnlinePaymentDto } from './customer-payment.dto.js';

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;

/**
 * The customer's own online payment (ADR-0036 §4.1). Ownership is checked inside the payment
 * transaction (another customer's order is 404). The browser never reports success: the status
 * only ever follows what the provider confirmed.
 */
@ApiTags('payments')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller()
@RequirePermissions(Permission.ORDERS_OWN)
export class CustomerPaymentController {
  constructor(private readonly online: OnlinePaymentsService) {}

  @Post('orders/:orderId/payment/checkout-session')
  @HttpCode(200)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      '8–128 chars. The attempt itself de-duplicates: a retry returns the same open session.',
  })
  @ApiOperation({
    summary:
      'Start or resume paying for my online order: returns the hosted payment page (409 PAYMENT_IN_PROGRESS, PAYMENT_WINDOW_CLOSED, PAYMENT_START_UNCERTAIN)',
  })
  @ApiEnvelopedResponse(CheckoutSessionDto)
  checkoutSession(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    if (!key || !KEY_PATTERN.test(key)) {
      throw new ApiError(400, ErrorCode.VALIDATION_FAILED, 'Invalid Idempotency-Key header.', [
        { field: 'Idempotency-Key', issue: 'must be 8-128 characters of [A-Za-z0-9_-:.]' },
      ]);
    }
    return this.online.startCheckout(orderId, p.userId, { requestId: ctx.requestId ?? null });
  }

  @Get('orders/:orderId/payment')
  @ApiOperation({
    summary:
      'The payment status of my online order (never accepts a success claim; may queue a provider status read)',
  })
  @ApiEnvelopedResponse(OnlinePaymentDto)
  status(@CurrentPrincipal() p: Principal, @Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.online.customerView(orderId, p.userId);
  }
}
