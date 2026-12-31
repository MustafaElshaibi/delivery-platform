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
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiError } from '../../../platform/http/api-error.js';
import { ErrorCode } from '../../../platform/http/error-codes.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CappedPageQuery } from '../../../platform/http/paging.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { CASH_OVERPAYMENT_REASON, ITEM_CLAIM_REASON } from '../domain/cash-refunds.js';
import { MANUAL_REASONS } from '../domain/refunds.js';
import { RefundRequestsService } from '../application/refund-requests.service.js';
import { OrderParties } from '../../ordering/ordering.public.js';

const STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
export const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};
const MINOR = /^[0-9]{1,16}$/;

export function keyOf(key: string | undefined): string {
  if (!key || !KEY_PATTERN.test(key)) {
    throw new ApiError(400, ErrorCode.VALIDATION_FAILED, 'Invalid Idempotency-Key header.', [
      { field: 'Idempotency-Key', issue: 'must be 8-128 characters of [A-Za-z0-9_-:.]' },
    ]);
  }
  return key;
}

class ProposeRefundDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: "Defaults to the order's own captured payment attempt",
  })
  @IsOptional()
  @IsUUID()
  attemptId?: string;
  @ApiProperty({ example: '50000', description: 'Minor units of the payment currency' })
  @IsString()
  @Matches(/^[1-9][0-9]{0,15}$/)
  amountMinor!: string;
  @ApiProperty({ enum: MANUAL_REASONS })
  @IsIn(MANUAL_REASONS)
  reasonCode!: (typeof MANUAL_REASONS)[number];
  @ApiProperty({ description: '3–1000 characters' })
  @IsString()
  @Length(3, 1000)
  note!: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A retry of a FAILED refund: repeats its amount and posts no second liability',
  })
  @IsOptional()
  @IsUUID()
  supersedesRefundId?: string;
}

class ProposeCashRefundDto {
  @ApiProperty({
    example: '10000',
    description: 'Minor units; at most the overpayment the courier kept and handed in',
  })
  @IsString()
  @Matches(/^[1-9][0-9]{0,15}$/)
  amountMinor!: string;
  @ApiProperty({ description: '3–1000 characters' })
  @IsString()
  @Length(3, 1000)
  note!: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'A retry of a FAILED cash refund: repeats its amount and posts no second liability',
  })
  @IsOptional()
  @IsUUID()
  supersedesRefundId?: string;
}

class RefundAllocationDto {
  @ApiProperty() @IsString() @Matches(MINOR) merchantPayableReversalMinor!: string;
  @ApiProperty() @IsString() @Matches(MINOR) commissionReversalMinor!: string;
  @ApiProperty() @IsString() @Matches(MINOR) deliveryFeeReversalMinor!: string;
  @ApiProperty() @IsString() @Matches(MINOR) platformDiscountReversalMinor!: string;
  @ApiProperty() @IsString() @Matches(MINOR) platformAbsorbedMinor!: string;
}

class ApproveRefundDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 500) note?: string;
  @ApiPropertyOptional({
    type: RefundAllocationDto,
    description:
      'Required after completion: who bears the refund (D-032). Debits must equal the refund plus the discount reversal.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RefundAllocationDto)
  allocation?: RefundAllocationDto;
}

class RejectRefundDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
  @ApiProperty({ description: '3–500 characters' }) @IsString() @Length(3, 500) note!: string;
}

class CancelRefundDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
}

class RefundRequestsQuery extends CappedPageQuery {
  @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() orderId?: string;
}

export class RefundRequestDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) paymentId!: string;
  @ApiProperty({ enum: ['PROVIDER', 'CASH'] }) method!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'Null for CASH' })
  attemptId!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ enum: [...MANUAL_REASONS, CASH_OVERPAYMENT_REASON, ITEM_CLAIM_REASON] })
  reasonCode!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) supersedesRefundId!: string | null;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @ApiProperty() proposedAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) refundId!: string | null;
  @ApiProperty() version!: number;
}

export class OrderRefundDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['PROVIDER', 'CASH'] }) method!: string;
  @ApiProperty({ enum: ['REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'UNKNOWN'] })
  status!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: ['AUTOMATIC', 'MANUAL'] }) origin!: string;
  @ApiProperty() reasonCode!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: Date, nullable: true }) settledAt!: Date | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) supersedesRefundId!: string | null;
}

export class RefundLineSuggestionDto {
  @ApiProperty({ format: 'uuid' }) orderItemId!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ description: 'What the customer paid for the whole line' }) refundMinor!: string;
  @ApiProperty({ type: RefundAllocationDto }) allocation!: RefundAllocationDto;
}

export class OrderRefundsDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The largest amount a new proposal would accept now; null when none would be. Information only: the proposal checks again.',
  })
  refundableMinor!: string | null;
  @ApiProperty({
    type: String,
    enum: ['PROVIDER', 'CASH'],
    nullable: true,
    description: 'Which proposal route that amount is for',
  })
  refundableMethod!: string | null;
  @ApiProperty({ type: [OrderRefundDto] }) refunds!: OrderRefundDto[];
  @ApiPropertyOptional({
    type: [RefundLineSuggestionDto],
    description:
      'Completed orders with a discount: the default allocation of each line from its stored share (ADR-0048). The approver still states the allocation.',
  })
  lineSuggestions?: RefundLineSuggestionDto[];
}

/**
 * Manual refunds with four eyes (ADR-0036 §6.2, T-PAYMENT-004). Proposing and deciding need
 * recent authentication (step-up); the decider is never the proposer, whatever their role.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
export class AdminRefundsController {
  constructor(
    private readonly requests: RefundRequestsService,
    private readonly orderRefs: OrderParties,
  ) {}

  @Get('refund-requests')
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({ summary: 'Manual refund proposals, newest first, paged (`meta.nextCursor`)' })
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiEnvelopedResponse(RefundRequestDto, { isArray: true, paged: true })
  async list(@Query() q: RefundRequestsQuery) {
    return this.orderRefs.numberedPage(await this.requests.list(q));
  }

  @Get('orders/:orderId/refunds')
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({
    summary:
      "Every refund of an order's payments and the amount that can still be proposed (no provider references)",
  })
  @ApiEnvelopedResponse(OrderRefundsDto)
  async ofOrder(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.orderRefs.one(await this.requests.ofOrder(orderId));
  }

  @Post('orders/:orderId/refund-requests')
  @RequirePermissions(Permission.REFUNDS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Propose a manual refund of a completed or closed order (nothing is refunded until a different person approves; 409 USE_CANCELLATION, REFUND_LIMIT_EXCEEDED)',
  })
  @ApiEnvelopedResponse(RefundRequestDto, { status: 201 })
  async propose(
    @CurrentPrincipal() principal: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: ProposeRefundDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(
      await this.requests.propose(orderId, body, keyOf(key), { principal, ctx }),
    );
  }

  @Post('orders/:orderId/cash-refund-requests')
  @RequirePermissions(Permission.REFUNDS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Propose a cash refund of the overpayment a courier kept, or retry the failed payment of a claim refund (decided by a different person on the refund-requests routes; 409 CASH_REFUND_NOT_ALLOWED, CASH_OVERPAYMENT_NOT_IN_BOOKS, CASH_OVERPAYMENT_NOT_HANDED_IN, REFUND_LIMIT_EXCEEDED, CASH_REFUND_FOR_FAILED_PROVIDER_REFUND_NOT_APPROVED)',
  })
  @ApiEnvelopedResponse(RefundRequestDto, { status: 201 })
  async proposeCash(
    @CurrentPrincipal() principal: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: ProposeCashRefundDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(
      await this.requests.proposeCash(orderId, body, keyOf(key), { principal, ctx }),
    );
  }

  @Post('refund-requests/:id/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Approve (never the proposer): creates the refund; the provider call follows. 409 REFUND_LIMIT_EXCEEDED, 422 ALLOCATION_REQUIRED after completion',
  })
  @ApiEnvelopedResponse(RefundRequestDto)
  async approve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ApproveRefundDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(
      await this.requests.approve(id, body, keyOf(key), { principal, ctx }),
    );
  }

  @Post('refund-requests/:id/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Reject (never the proposer; a note is required)' })
  @ApiEnvelopedResponse(RefundRequestDto)
  async reject(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: RejectRefundDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.requests.reject(id, body, keyOf(key), { principal, ctx }));
  }

  @Post('refund-requests/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Cancel an open proposal (the proposer, or anyone who may approve)' })
  @ApiEnvelopedResponse(RefundRequestDto)
  async cancel(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: CancelRefundDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.requests.cancel(id, body, keyOf(key), { principal, ctx }));
  }
}
