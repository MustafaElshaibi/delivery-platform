import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RawResponse } from '../../../platform/http/envelope.js';
import { OkDto } from '../../../platform/http/ok.dto.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import {
  CourierContactDto,
  CourierContactService,
  DeliveryMessagesDto,
  DeliveryMessagesSeenDto,
  DeliveryPinService,
  SendDeliveryMessageDto,
  TrackingService,
} from '../../delivery/delivery.public.js';
import { QuoteService } from '../../pricing/pricing.public.js';
import { ReceiptFileQuery } from '../../reporting/reporting.public.js';
import { OrderReviewRegistry } from '../application/order-review-port.js';
import { OrderReceiptService } from '../application/order-receipt.service.js';
import { OrderService } from '../application/order.service.js';
import { ReorderService } from '../application/reorder.service.js';
import { QuoteDto } from './cart.dto.js';
import {
  DeliveryPinDto,
  OrderDto,
  OrderHistoryDto,
  OrderSummaryDto,
  OrderTimelineDto,
  PlaceOrderDto,
  ReceiptDto,
  ReorderDto,
  ReorderRequestDto,
  TrackingDto,
} from './order.dto.js';

/** The customer's own orders (T-ORDER-002/003). Other customers' orders are 404. */
@ApiTags('orders')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller()
@RequirePermissions(Permission.ORDERS_OWN)
export class OrdersController {
  constructor(
    private readonly orders: OrderService,
    private readonly quotes: QuoteService,
    private readonly pins: DeliveryPinService,
    private readonly reviews: OrderReviewRegistry,
    private readonly trackingViews: TrackingService,
    private readonly receipts: OrderReceiptService,
    private readonly reorders: ReorderService,
    private readonly contact: CourierContactService,
  ) {}

  @Post('orders/:orderId/reorder')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Fill my cart again from one of my finished orders, at current prices, saying what was left out ' +
      '(409 CART_NOT_EMPTY or CART_STORE_MISMATCH unless replaceCart; 422 ORDER_STILL_OPEN)',
  })
  @ApiEnvelopedResponse(ReorderDto)
  reorder(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: ReorderRequestDto,
  ) {
    return this.reorders.again(p.userId, orderId, body.replaceCart === true);
  }

  @Get('orders/:orderId/receipt')
  @ApiOperation({
    summary: 'The receipt of one of my delivered orders (409 RECEIPT_NOT_AVAILABLE before that)',
  })
  @ApiEnvelopedResponse(ReceiptDto)
  receipt(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.receipts.forCustomer(orderId, p.userId);
  }

  @Get('orders/:orderId/receipt/file')
  @RawResponse()
  @ApiOperation({
    summary: "The receipt of one of my delivered orders as a PDF in the platform's design",
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'PDF', schema: { type: 'string', format: 'binary' } })
  async receiptFile(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Query() q: ReceiptFileQuery,
  ) {
    return this.receipts.file(await this.receipts.forCustomer(orderId, p.userId), {
      language: q.language,
      inline: q.inline ?? false,
    });
  }

  @Get('orders/:orderId/tracking')
  @ApiOperation({
    summary:
      'Where my order is: the courier position only while the delivery is on the way (policy `delivery.tracking`)',
  })
  @ApiEnvelopedResponse(TrackingDto)
  async tracking(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<TrackingDto> {
    return this.trackingViews.view(await this.orders.trackingSubject(orderId, p.userId));
  }

  @Get('orders/:orderId/courier')
  @ApiOperation({
    summary:
      'The courier who has my order now and how to reach them, or null (policy `delivery.contact`)',
  })
  @ApiEnvelopedResponse(CourierContactDto, { nullable: true })
  async courier(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    await this.orders.ensureOwn(orderId, p.userId);
    return this.contact.forCustomer(orderId, p.userId);
  }

  @Get('orders/:orderId/messages')
  @ApiOperation({ summary: 'Messages with the courier of the delivery under way' })
  @ApiEnvelopedResponse(DeliveryMessagesDto)
  async messages(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) id: string,
  ) {
    await this.orders.ensureOwn(id, p.userId);
    return this.contact.thread({ author: 'CUSTOMER', userId: p.userId, orderId: id });
  }

  @Post('orders/:orderId/messages')
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '8–128 chars' })
  @ApiOperation({
    summary:
      'Write to the courier. 409 DELIVERY_CHAT_CLOSED once the courier no longer has the order',
  })
  @ApiEnvelopedResponse(DeliveryMessagesDto, { status: 201 })
  async sendMessage(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) id: string,
    @Body() body: SendDeliveryMessageDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    await this.orders.ensureOwn(id, p.userId);
    return this.contact.send(
      { author: 'CUSTOMER', userId: p.userId, orderId: id },
      body.body,
      key ?? '',
    );
  }

  @Post('orders/:orderId/messages/seen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark the messages of the courier as seen' })
  @ApiEnvelopedResponse(OkDto)
  async messagesSeen(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) id: string,
    @Body() body: DeliveryMessagesSeenDto,
  ): Promise<OkDto> {
    await this.orders.ensureOwn(id, p.userId);
    await this.contact.seen(
      { author: 'CUSTOMER', userId: p.userId, orderId: id },
      body.lastMessageId,
    );
    return { status: 'ok' };
  }

  @Get('orders/:orderId/delivery-pin')
  @ApiOperation({
    summary:
      'Whether the handover of my order needs my delivery code (D-025) and its state; never the code itself',
  })
  @ApiEnvelopedResponse(DeliveryPinDto)
  async deliveryPin(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    await this.orders.ensureOwn(orderId, p.userId);
    return this.pins.customerView(orderId, p.userId);
  }

  @Post('orders/:orderId/delivery-pin')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Show me a delivery code to read out to the courier (returned only in this response). Asking again replaces the code; wrong attempts still count.',
  })
  @ApiEnvelopedResponse(DeliveryPinDto)
  async issueDeliveryPin(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    await this.orders.ensureOwn(orderId, p.userId);
    return this.pins.issueForCustomer(orderId, p.userId);
  }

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
  async get(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    const order = await this.orders.view(orderId, p.userId);
    return { ...order, review: await this.reviews.get().summary(orderId, p.userId) };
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

  @Get('orders/:orderId/timeline')
  @ApiOperation({
    summary: 'The steps one of my orders has passed, with times, delivery included; oldest first',
  })
  @ApiEnvelopedResponse(OrderTimelineDto, { isArray: true })
  timeline(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.orders.timeline(orderId, p.userId);
  }

  @Get('checkout/quotes/:quoteId')
  @ApiOperation({ summary: 'One of my quotes (e.g. the fresh quote named by QUOTE_CHANGED)' })
  @ApiEnvelopedResponse(QuoteDto)
  quote(@CurrentPrincipal() p: Principal, @Param('quoteId', new ParseUUIDPipe()) quoteId: string) {
    return this.quotes.view(p.userId, quoteId);
  }
}
