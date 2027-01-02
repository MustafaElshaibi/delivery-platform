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
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { DeliveryWindowDto } from '../../merchants/merchants.public.js';
import { LATER_ISSUES } from '../domain/later-order.js';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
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
  INVENTORY_CHOICES,
  RESPONSIBLE_PARTIES,
  STAFF_CANCEL_REASONS,
  StaffOrders,
} from '../application/staff-orders.js';
import { ORDER_STATUSES, type OrderStatus } from '../domain/order-state.js';
import { TransitionResultDto } from './order-actions.controller.js';
import { OrderArrivalDto, OrderDto } from './order.dto.js';

const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};
const DELIVERY_STATUSES = [
  'PENDING',
  'SEARCHING',
  'ASSIGNED',
  'AT_STORE',
  'PICKED_UP',
  'EN_ROUTE',
  'DELIVERED',
  'FAILED',
  'RETURNED',
  'CANCELLED',
];

export class StaffCancelDto {
  @ApiProperty({ enum: STAFF_CANCEL_REASONS })
  @IsIn(STAFF_CANCEL_REASONS)
  reasonCode!: (typeof STAFF_CANCEL_REASONS)[number];
  @ApiProperty({ description: 'What happened and who asked (recorded and audited)' })
  @IsString()
  @Length(3, 1000)
  note!: string;
  @ApiProperty({
    enum: INVENTORY_CHOICES,
    description:
      'RELEASE puts the goods back on sale; WRITE_OFF removes prepared or spoiled goods from stock (D-010). Before acceptance only RELEASE is allowed.',
  })
  @IsIn(INVENTORY_CHOICES)
  inventory!: (typeof INVENTORY_CHOICES)[number];
  @ApiPropertyOptional({
    enum: RESPONSIBLE_PARTIES,
    description: 'Financial responsibility; UNDETERMINED until reviewed (never assumed, D-007)',
  })
  @IsOptional()
  @IsIn(RESPONSIBLE_PARTIES)
  responsibleParty?: (typeof RESPONSIBLE_PARTIES)[number];
  @ApiPropertyOptional({
    enum: ORDER_STATUSES,
    description: 'The status the console showed; a different current status is a 409',
  })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  expectedStatus?: OrderStatus;
}

export class StaffOrderRowDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '48213907', description: 'The reference people read out' })
  orderNumber!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty() customerStatus!: string;
  @ApiProperty({ type: String, nullable: true, enum: DELIVERY_STATUSES })
  deliveryStatus!: string | null;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) paymentMethod!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2, description: 'Minor digits of the currency' })
  currencyExponent!: number;
  @ApiProperty() payableMinor!: string;
  @ApiProperty({ type: Date, nullable: true }) placedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: DeliveryWindowDto, nullable: true })
  deliveryWindow!: DeliveryWindowDto | null;
  @ApiPropertyOptional({
    type: OrderArrivalDto,
    nullable: true,
    description: 'The arrival time the customer was shown (D-175)',
  })
  arrival?: OrderArrivalDto | null;
}

export class StaffOrderPageDto {
  @ApiProperty({ type: [StaffOrderRowDto] }) items!: StaffOrderRowDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) nextCursor!: string | null;
}

/** D-121: Operations and Support call the store; Finance does not. */
const seesStorePhone = (p: Principal): boolean =>
  p.permissions.has(Permission.MERCHANTS_MANAGE) || p.permissions.has(Permission.SUPPORT_MANAGE);

class StaffWaitingOrderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null when the store has none, or when the caller may not see it',
  })
  storePhone!: string | null;
  @ApiProperty({ type: Date }) placedAt!: Date;
  @ApiProperty({ type: 'integer', description: 'Seconds left to answer, by the database clock' })
  secondsToAccept!: number;
  @ApiProperty({ description: "The store's reminder time has passed" })
  reminderDue!: boolean;
  @ApiProperty({ type: DeliveryWindowDto, nullable: true })
  deliveryWindow!: DeliveryWindowDto | null;
}

export class StaffWaitingOrdersDto {
  @ApiProperty({ type: [StaffWaitingOrderDto] }) items!: StaffWaitingOrderDto[];
  @ApiProperty({ description: 'Whether the caller may see store phones' })
  storePhoneVisible!: boolean;
  @ApiProperty({ description: 'More orders wait than are listed' }) truncated!: boolean;
}

class StaffLateOrderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null when the store has none, or when the caller may not see it',
  })
  storePhone!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Null while no courier has it' })
  courierName!: string | null;
  @ApiProperty({ type: String, nullable: true, enum: DELIVERY_STATUSES })
  deliveryStatus!: string | null;
  @ApiProperty({ description: 'The end of the arrival time the customer was shown' })
  latest!: Date;
  @ApiProperty({ type: 'integer', description: 'Whole minutes past it, by the database clock' })
  minutesLate!: number;
}

export class StaffLateOrdersDto {
  @ApiProperty({ type: [StaffLateOrderDto], description: 'Most late first' })
  items!: StaffLateOrderDto[];
  @ApiProperty({ description: 'Whether the caller may see store phones' })
  storePhoneVisible!: boolean;
  @ApiProperty({ description: 'More orders are late than are listed' }) truncated!: boolean;
}

class StaffLaterOrderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() orderNumber!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, nullable: true }) storePhone!: string | null;
  @ApiProperty({ type: String, nullable: true }) deliveryStatus!: string | null;
  @ApiProperty({ type: DeliveryWindowDto }) deliveryWindow!: DeliveryWindowDto;
  @ApiProperty({ description: 'The latest start that keeps the window' }) startBy!: Date;
  @ApiProperty({ enum: LATER_ISSUES, isArray: true }) issues!: string[];
}

export class StaffLaterOrdersDto {
  @ApiProperty({ type: [StaffLaterOrderDto], description: 'Earliest window first' })
  items!: StaffLaterOrderDto[];
  @ApiProperty() storePhoneVisible!: boolean;
  @ApiProperty() truncated!: boolean;
}

class StaffHistoryDto {
  @ApiProperty({ enum: ORDER_STATUSES, nullable: true, type: String }) fromStatus!: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) toStatus!: string;
  @ApiProperty({ enum: ['CUSTOMER', 'MERCHANT', 'SUPPORT', 'ADMIN', 'SYSTEM'] }) actorType!: string;
  @ApiProperty({ type: String, nullable: true }) reasonCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() createdAt!: Date;
}

class StaffDeliveryDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) status!: string;
  @ApiProperty({ enum: ['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] })
  mode!: string;
  @ApiProperty({ enum: ['STORE', 'PLATFORM'], description: 'Whose couriers serve it' })
  leg!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) assignmentId!: string | null;
  @ApiProperty({ type: Date, nullable: true }) escalatedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) escalationReason!: string | null;
  @ApiProperty() pinRequired!: boolean;
  @ApiProperty({ type: String, nullable: true }) closedReason!: string | null;
}

class StaffCancellationDto {
  @ApiProperty({ enum: ORDER_STATUSES }) fromStatus!: string;
  @ApiProperty({ enum: ['SUPPORT', 'ADMIN'] }) actorType!: string;
  @ApiProperty({ format: 'uuid' }) actorId!: string;
  @ApiProperty({ enum: STAFF_CANCEL_REASONS }) reasonCode!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ enum: ['RELEASED', 'WRITTEN_OFF'] }) inventoryDisposition!: string;
  @ApiProperty({
    enum: [
      'CASH_VOIDED',
      'ONLINE_VOIDED',
      'ONLINE_REFUND_REQUESTED',
      'ONLINE_PENDING_RECONCILIATION',
    ],
  })
  paymentConsequence!: string;
  @ApiProperty({ type: String, nullable: true, enum: DELIVERY_STATUSES })
  deliveryStatus!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty({ enum: RESPONSIBLE_PARTIES }) responsibleParty!: string;
  @ApiProperty({ description: 'No compensation policy is approved yet: flagged for review' })
  compensationReview!: boolean;
  @ApiProperty() createdAt!: Date;
}

export class StaffOrderDto extends OrderDto {
  @ApiProperty({ format: 'uuid' }) customerId!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['MERCHANT', 'PLATFORM'],
    description: 'Who pays for the discount',
  })
  discountFunding!: string | null;
  @ApiProperty({ type: 'integer', example: 2, description: 'Minor digits of the currency' })
  currencyExponent!: number;
  @ApiProperty({ type: [StaffHistoryDto] }) history!: StaffHistoryDto[];
  @ApiProperty({ type: StaffDeliveryDto, nullable: true }) delivery!: StaffDeliveryDto | null;
  @ApiProperty({ type: StaffCancellationDto, nullable: true })
  cancellation!: StaffCancellationDto | null;
  @ApiProperty({
    description:
      'The console may offer cancellation (cash order, before pickup); the API re-checks it',
  })
  canCancel!: boolean;
  @ApiProperty({ description: 'The store accepted it: staff must choose RELEASE or WRITE_OFF' })
  inventoryChoiceNeeded!: boolean;
}

/**
 * The order monitor and staff cancellation (T-WEB-003, T-ORDER-005, D-007). The list carries no
 * customer contact; opening one order does and is audited (D-023).
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly staff: StaffOrders) {}

  @Get()
  @RequirePermissions(Permission.ORDERS_READ)
  @ApiOperation({
    summary:
      'Orders, newest first (50 a page): by status, branch or market, or found by reference or customer phone',
  })
  @ApiQuery({ name: 'status', enum: ORDER_STATUSES, required: false })
  @ApiQuery({ name: 'storeId', required: false, format: 'uuid' })
  @ApiQuery({ name: 'marketId', required: false, format: 'uuid' })
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'The end of an order id (e.g. 44CD3D) or the customer phone',
  })
  @ApiQuery({ name: 'cursor', required: false, format: 'uuid' })
  @ApiQuery({
    name: 'later',
    required: false,
    enum: ['true'],
    description: 'Only orders for a later time',
  })
  @ApiEnvelopedResponse(StaffOrderPageDto)
  list(
    @Query('status') status?: string,
    @Query('storeId', new ParseUUIDPipe({ optional: true })) storeId?: string,
    @Query('marketId', new ParseUUIDPipe({ optional: true })) marketId?: string,
    @Query('q') q?: string,
    @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string,
    @Query('later') later?: string,
  ) {
    return this.staff.list({
      status: status ? (status as OrderStatus) : undefined,
      storeId,
      marketId,
      q: q?.slice(0, 64),
      cursor,
      later: later === 'true',
    });
  }

  // Before ':orderId', which would otherwise take the path.
  @Get('awaiting-answer')
  @RequirePermissions(Permission.ORDERS_READ)
  @ApiOperation({
    summary:
      'Orders whose store has not answered, overdue reminders first (at most 100). The store ' +
      'phone is filled only for staff who also hold merchants.manage or support.manage',
  })
  @ApiEnvelopedResponse(StaffWaitingOrdersDto)
  waiting(@CurrentPrincipal() p: Principal) {
    return this.staff.waiting(seesStorePhone(p));
  }

  @Get('late')
  @RequirePermissions(Permission.ORDERS_READ)
  @ApiOperation({
    summary:
      'Open orders past the arrival time their customer was shown, the most late first (at most ' +
      '100, D-175). Store phone only with merchants.manage or support.manage',
  })
  @ApiEnvelopedResponse(StaffLateOrdersDto)
  late(@CurrentPrincipal() p: Principal) {
    return this.staff.late(seesStorePhone(p));
  }

  @Get('later-attention')
  @RequirePermissions(Permission.ORDERS_READ)
  @ApiOperation({
    summary:
      'Open later orders to look at: unanswered, not started in time, without a courier, or of a ' +
      'closed or stopped store (T-ORDER-011). Store phone only with merchants.manage or support.manage',
  })
  @ApiEnvelopedResponse(StaffLaterOrdersDto)
  laterAttention(@CurrentPrincipal() p: Principal) {
    return this.staff.laterAttention(seesStorePhone(p));
  }

  @Get(':orderId')
  @RequirePermissions(Permission.ORDERS_READ)
  @ApiOperation({
    summary:
      'One order with the customer contact, history, delivery and any cancellation record (audited)',
  })
  @ApiEnvelopedResponse(StaffOrderDto)
  view(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.staff.view(orderId, { userId: p.userId, requestId: ctx.requestId ?? null });
  }

  @Post(':orderId/cancel')
  @HttpCode(200)
  @RequirePermissions(Permission.ORDERS_CANCEL)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Cancel a cash order before pickup (D-007): the delivery is cancelled, the stock released or written off, the cash voided; audited. 409 DELIVERY_ALREADY_PICKED_UP after pickup',
  })
  @ApiEnvelopedResponse(TransitionResultDto)
  cancel(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: StaffCancelDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.staff.cancel(p, orderId, body, key ?? '', ctx);
  }
}
