import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { QuoteService } from '../../pricing/pricing.public.js';
import { OrderService } from '../application/order.service.js';
import { QuoteDto } from './cart.dto.js';
import { OrderDto, OrderHistoryDto, OrderSummaryDto, PlaceOrderDto } from './order.dto.js';

/** The customer's own orders (T-ORDER-002/003). Other customers' orders are 404. */
@ApiTags('orders')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller()
@RequirePermissions(Permission.ORDERS_OWN)
export class OrdersController {
  constructor(
    private readonly orders: OrderService,
    private readonly quotes: QuoteService,
  ) {}

  @Post('orders')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: '8–128 chars; retries replay',
  })
  @ApiOperation({
    summary:
      'Place a cash order from my cart and a confirmed quote (409 QUOTE_CHANGED names a fresh quote)',
  })
  @ApiEnvelopedResponse(OrderDto, { status: 201 })
  async place(
    @CurrentPrincipal() p: Principal,
    @Body() body: PlaceOrderDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.orders.place(p.userId, body, key ?? '', ctx);
    res.status(result.status);
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }

  @Get('orders')
  @ApiOperation({ summary: 'My recent orders (newest first, 50)' })
  @ApiEnvelopedResponse(OrderSummaryDto, { isArray: true })
  list(@CurrentPrincipal() p: Principal) {
    return this.orders.list(p.userId);
  }

  @Get('orders/:orderId')
  @ApiOperation({ summary: 'One of my orders, with its snapshot, totals and payment' })
  @ApiEnvelopedResponse(OrderDto)
  get(@CurrentPrincipal() p: Principal, @Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.orders.view(orderId, p.userId);
  }

  @Get('orders/:orderId/status-history')
  @ApiOperation({ summary: 'Status changes of one of my orders' })
  @ApiEnvelopedResponse(OrderHistoryDto, { isArray: true })
  history(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.orders.history(orderId, p.userId);
  }

  @Get('checkout/quotes/:quoteId')
  @ApiOperation({ summary: 'One of my quotes (e.g. the fresh quote named by QUOTE_CHANGED)' })
  @ApiEnvelopedResponse(QuoteDto)
  quote(@CurrentPrincipal() p: Principal, @Param('quoteId', new ParseUUIDPipe()) quoteId: string) {
    return this.quotes.view(p.userId, quoteId);
  }
}
