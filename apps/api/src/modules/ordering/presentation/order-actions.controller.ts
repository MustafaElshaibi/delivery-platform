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
} from '@nestjs/common';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DomainError } from '../../../common/errors/domain-error.js';
import { DeliveryWindowDto } from '../../merchants/merchants.public.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { RawResponse } from '../../../platform/http/envelope.js';
import { ReceiptFileQuery } from '../../reporting/reporting.public.js';
import { OrderReceiptService } from '../application/order-receipt.service.js';
import { OrderActions, REJECT_REASONS } from '../application/order-actions.js';
import { ORDER_STATUSES, type OrderStatus } from '../domain/order-state.js';
import { OrderArrivalDto, ReceiptDto } from './order.dto.js';

const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};

export class OrderActionDto {
  @ApiPropertyOptional({
    enum: ORDER_STATUSES,
    description: 'The status your screen showed; a different current status is a 409',
  })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  expectedStatus?: OrderStatus;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 300)
  note?: string | null;
}

export class RejectOrderDto extends OrderActionDto {
  @ApiProperty({ enum: REJECT_REASONS }) @IsIn(REJECT_REASONS) reasonCode!: string;
}

export class AmendmentDecisionDto extends OrderActionDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The proposal your screen showed; if another one is pending now: 409 AMENDMENT_CHANGED',
  })
  @IsOptional()
  @IsUUID()
  amendmentId?: string;
}

class UnavailableOrderItemDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() orderItemId!: string;
  @ApiProperty({ minimum: 1, maximum: 1000 })
  @IsInt()
  @Min(1)
  @Max(1000)
  unavailableQuantity!: number;
}

export class UnavailableItemsDto {
  @ApiPropertyOptional({ enum: ORDER_STATUSES })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  expectedStatus?: OrderStatus;
  @ApiProperty({ type: [UnavailableOrderItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => UnavailableOrderItemDto)
  items!: UnavailableOrderItemDto[];
}

export class UpcomingOrdersQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() storeId!: string;
}

export class AffectedOrdersQueryDto extends UpcomingOrdersQueryDto {
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;
}

export class TransitionResultDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) from!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) to!: string;
  @ApiProperty() version!: number;
}

export class MerchantWaitingOrderDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: 'integer', description: 'Seconds left to answer, by the database clock' })
  secondsToAccept!: number;
  @ApiProperty({
    type: 'integer',
    description: "Seconds until the store's reminder is due; 0 once it is",
  })
  secondsToReminder!: number;
  @ApiProperty({ type: DeliveryWindowDto, nullable: true })
  deliveryWindow!: DeliveryWindowDto | null;
  @ApiProperty({ type: Date, nullable: true }) startBy!: Date | null;
}

export class MerchantOrderToStartDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: DeliveryWindowDto }) deliveryWindow!: DeliveryWindowDto;
  @ApiProperty() startBy!: Date;
  @ApiProperty({
    type: 'integer',
    description: 'Seconds until the store has to start, by the database clock; 0 once it should',
  })
  secondsToStart!: number;
}

export class MerchantCancelledOrderDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Dismiss with POST /me/notifications/{notificationId}/read',
  })
  notificationId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: DeliveryWindowDto }) deliveryWindow!: DeliveryWindowDto;
  @ApiProperty({ enum: ['CUSTOMER', 'SUPPORT'], description: 'SUPPORT: platform staff' })
  cancelledBy!: 'CUSTOMER' | 'SUPPORT';
  @ApiProperty() cancelledAt!: Date;
}

export class MerchantDeliveryIncidentDto {
  @ApiProperty({ description: 'D-009 cause reported by the courier' }) cause!: string;
  @ApiProperty({ description: 'false once support resolved it' }) open!: boolean;
  @ApiProperty({ description: 'The branch already confirmed that the goods are back' })
  returnConfirmed!: boolean;
}

export class MerchantOrderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '48213907', description: 'The reference people read out' })
  orderNumber!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty() customerStatus!: string;
  @ApiProperty({ type: String, nullable: true, example: 'SEARCHING' })
  deliveryStatus!: string | null;
  @ApiProperty({
    type: MerchantDeliveryIncidentDto,
    nullable: true,
    description: 'Failed delivery after pickup (D-009), else null',
  })
  deliveryIncident!: MerchantDeliveryIncidentDto | null;
  @ApiProperty() version!: number;
  @ApiProperty() currency!: string;
  @ApiProperty() payableMinor!: string;
  @ApiProperty() confirmedPayableMinor!: string;
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) paymentMethod!: string;
  @ApiProperty({ description: 'Units to prepare (sum of line quantities)' }) itemCount!: number;
  @ApiProperty({ type: Date, nullable: true }) placedAt!: Date | null;
  @ApiProperty({ type: Date, nullable: true }) acceptanceDeadline!: Date | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Seconds left to accept by the server clock (PLACED only)',
  })
  secondsToAccept!: number | null;
  @ApiProperty({ type: String, nullable: true }) notes!: string | null;
  @ApiProperty({
    type: DeliveryWindowDto,
    nullable: true,
    description: 'Set for an order for a later time (T-ORDER-011)',
  })
  deliveryWindow!: DeliveryWindowDto | null;
  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'The customer can cancel until then; start-preparing is refused before it',
  })
  cancellationDeadline!: Date | null;
  @ApiProperty({ type: Date, nullable: true, description: 'Latest start that keeps the window' })
  startBy!: Date | null;
  @ApiPropertyOptional({
    type: OrderArrivalDto,
    nullable: true,
    description: 'The arrival time the customer was shown (D-175)',
  })
  arrival?: OrderArrivalDto | null;
}

class MerchantOrderOptionDto {
  @ApiProperty() groupName!: string;
  @ApiProperty() name!: string;
  @ApiProperty() priceMinor!: string;
}

class MerchantOrderItemDto {
  @ApiProperty({ format: 'uuid' }) orderItemId!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ type: [MerchantOrderOptionDto] }) options!: MerchantOrderOptionDto[];
  @ApiProperty() quantity!: number;
  @ApiProperty() unitPriceMinor!: string;
  @ApiProperty() lineTotalMinor!: string;
}

class MerchantOrderTotalsDto {
  @ApiProperty() itemsSubtotalMinor!: string;
  @ApiProperty({ description: "The store's own offer: the store pays it" })
  merchantDiscountMinor!: string;
  @ApiProperty({ description: "A platform code: the store's earnings do not change" })
  platformDiscountMinor!: string;
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty() cashRoundingMinor!: string;
  @ApiProperty() payableMinor!: string;
}

class MerchantOrderPaymentDto {
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) method!: string;
  @ApiProperty() status!: string;
  @ApiProperty() expectedMinor!: string;
}

class MerchantOrderHistoryDto {
  @ApiProperty({ enum: ORDER_STATUSES }) toStatus!: string;
  @ApiProperty() actorType!: string;
  @ApiProperty({ type: String, nullable: true }) reasonCode!: string | null;
  @ApiProperty() createdAt!: Date;
}

class MerchantPendingAmendmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() deadlineAt!: Date;
  @ApiProperty() proposedPayableMinor!: string;
}

export class MerchantOrderDetailDto extends MerchantOrderDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() deliveryMode!: string;
  @ApiProperty({ type: String, nullable: true }) missingItemsPolicy!: string | null;
  @ApiProperty({ type: MerchantPendingAmendmentDto, nullable: true })
  pendingAmendment!: MerchantPendingAmendmentDto | null;
  @ApiProperty({ type: [MerchantOrderItemDto] }) items!: MerchantOrderItemDto[];
  @ApiProperty({ type: MerchantOrderTotalsDto }) totals!: MerchantOrderTotalsDto;
  @ApiProperty({ type: MerchantOrderPaymentDto, nullable: true })
  payment!: MerchantOrderPaymentDto | null;
  @ApiProperty({ type: String, nullable: true }) closedReason!: string | null;
  @ApiProperty({ type: [MerchantOrderHistoryDto] }) history!: MerchantOrderHistoryDto[];
}

/** Customer cancellation (D-007): free while AWAITING_PAYMENT or PLACED. */
@ApiTags('orders')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('orders')
@RequirePermissions(Permission.ORDERS_OWN)
export class CustomerOrderActionsController {
  constructor(private readonly actions: OrderActions) {}

  @Post(':orderId/amendment/approve')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Approve removal of unavailable items from my order' })
  @ApiEnvelopedResponse(TransitionResultDto)
  approveAmendment(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: AmendmentDecisionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.amendmentResponse(p.userId, orderId, 'approve', body, key ?? '', ctx);
  }

  @Post(':orderId/amendment/decline')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Decline removal of unavailable items and cancel my order' })
  @ApiEnvelopedResponse(TransitionResultDto)
  declineAmendment(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: AmendmentDecisionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.amendmentResponse(p.userId, orderId, 'decline', body, key ?? '', ctx);
  }

  @Post(':orderId/cancel')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Cancel my order (only before the store accepts it)' })
  @ApiEnvelopedResponse(TransitionResultDto)
  cancel(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: OrderActionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.cancelByCustomer(p.userId, orderId, body, key ?? '', ctx);
  }
}

/** Branch order handling (orders.handle). The live order board UI is T-WEB-002 (Phase 5). */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('merchant/orders')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantOrdersController {
  constructor(
    private readonly actions: OrderActions,
    private readonly receipts: OrderReceiptService,
  ) {}

  @Get(':orderId/receipt')
  @ApiOperation({
    summary:
      "The customer's receipt of a delivered order of my branch (409 RECEIPT_NOT_AVAILABLE before that)",
  })
  @ApiEnvelopedResponse(ReceiptDto)
  receipt(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.receipts.forMerchant(p, orderId);
  }

  @Get(':orderId/receipt/file')
  @RawResponse()
  @ApiOperation({ summary: "The customer's receipt of a delivered order of my branch, as a PDF" })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'PDF', schema: { type: 'string', format: 'binary' } })
  async receiptFile(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Query() q: ReceiptFileQuery,
  ) {
    return this.receipts.file(await this.receipts.forMerchant(p, orderId), {
      language: q.language,
      inline: q.inline ?? false,
    });
  }

  @Post(':orderId/unavailable-items')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Mark fixed-unit items unavailable before acceptance (D-015)' })
  @ApiEnvelopedResponse(TransitionResultDto)
  unavailableItems(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: UnavailableItemsDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.unavailableItems(p, orderId, body, key ?? '', ctx);
  }

  // Before ':orderId', which would otherwise take the path.
  @Get('waiting')
  @ApiOperation({
    summary:
      'Orders waiting for an answer in every branch where I may answer them, the most urgent first ' +
      '(at most 50)',
  })
  @ApiEnvelopedResponse(MerchantWaitingOrderDto, { isArray: true })
  waiting(@CurrentPrincipal() p: Principal) {
    return this.actions.waitingForMember(p);
  }

  @Get('to-start')
  @ApiOperation({
    summary:
      'Accepted later orders in my branches that are due to start within 15 minutes or already ' +
      '(at most 50, D-116)',
  })
  @ApiEnvelopedResponse(MerchantOrderToStartDto, { isArray: true })
  toStart(@CurrentPrincipal() p: Principal) {
    return this.actions.toStartForMember(p);
  }

  @Get('cancelled-alerts')
  @ApiOperation({
    summary:
      'Later orders the customer or support cancelled after my branch accepted them, not yet ' +
      'dismissed by me (at most 50, newest first, D-134, D-140)',
  })
  @ApiEnvelopedResponse(MerchantCancelledOrderDto, { isArray: true })
  cancelledAlerts(@CurrentPrincipal() p: Principal) {
    return this.actions.cancelledForMember(p);
  }

  @Get()
  @ApiOperation({
    summary:
      "A branch's orders: all waiting for an answer first (earliest deadline first), then the " +
      'newest 100 others',
  })
  @ApiQuery({ name: 'storeId', format: 'uuid' })
  @ApiQuery({ name: 'status', enum: ORDER_STATUSES, required: false })
  @ApiEnvelopedResponse(MerchantOrderDto, { isArray: true })
  list(
    @CurrentPrincipal() p: Principal,
    @Query('storeId', new ParseUUIDPipe()) storeId: string,
    @Query('status') status?: string,
  ) {
    const filter = ORDER_STATUSES.includes(status as OrderStatus)
      ? (status as OrderStatus)
      : undefined;
    return this.actions.listForStore(p, storeId, filter);
  }

  @Get('upcoming')
  @ApiOperation({
    summary: "A branch's open later orders, the earliest window first (T-ORDER-011)",
  })
  @ApiEnvelopedResponse(MerchantOrderDto, { isArray: true })
  upcoming(@CurrentPrincipal() p: Principal, @Query() query: UpcomingOrdersQueryDto) {
    return this.actions.upcomingForStore(p, query.storeId);
  }

  @Get('affected')
  @ApiOperation({
    summary:
      'Open later orders a planned closure would affect; without a period, all of them (before a ' +
      'pause). Owner or manager. Nothing is cancelled (D-108)',
  })
  @ApiEnvelopedResponse(MerchantOrderDto, { isArray: true })
  affected(@CurrentPrincipal() p: Principal, @Query() query: AffectedOrdersQueryDto) {
    if ((query.startsAt === undefined) !== (query.endsAt === undefined)) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Give both times or neither.', [
        { field: query.startsAt === undefined ? 'startsAt' : 'endsAt', issue: 'required' },
      ]);
    }
    return this.actions.affectedForStore(
      p,
      query.storeId,
      query.startsAt
        ? { startsAt: new Date(query.startsAt), endsAt: new Date(query.endsAt!) }
        : undefined,
    );
  }

  @Get(':orderId')
  @ApiOperation({
    summary: 'One order of my branch: items, notes, totals, payment, history (no customer contact)',
  })
  @ApiEnvelopedResponse(MerchantOrderDetailDto)
  detail(@CurrentPrincipal() p: Principal, @Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.actions.detailForMerchant(p, orderId);
  }

  @Post(':orderId/accept')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Accept a PLACED order before its deadline (409 after it)' })
  @ApiEnvelopedResponse(TransitionResultDto)
  accept(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: OrderActionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.merchant(p, orderId, 'accept', body, key ?? '', ctx);
  }

  @Post(':orderId/reject')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Reject a PLACED order with a reason (stock released, cash voided)' })
  @ApiEnvelopedResponse(TransitionResultDto)
  reject(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: RejectOrderDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.merchant(p, orderId, 'reject', body, key ?? '', ctx);
  }

  @Post(':orderId/start-preparing')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'ACCEPTED → PREPARING' })
  @ApiEnvelopedResponse(TransitionResultDto)
  startPreparing(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: OrderActionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.merchant(p, orderId, 'start-preparing', body, key ?? '', ctx);
  }

  @Post(':orderId/ready')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'PREPARING → READY' })
  @ApiEnvelopedResponse(TransitionResultDto)
  ready(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: OrderActionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.actions.merchant(p, orderId, 'ready', body, key ?? '', ctx);
  }
}
