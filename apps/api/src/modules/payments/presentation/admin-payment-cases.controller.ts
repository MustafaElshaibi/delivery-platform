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
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';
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
import { PaymentCaseService } from '../application/payment-cases.service.js';
import { OrderParties } from '../../ordering/ordering.public.js';

const STATUSES = ['OPEN', 'ESCALATED', 'RESOLUTION_PROPOSED', 'RESOLVED'] as const;
const KINDS = [
  'REFUND_PENDING_S4',
  'ATTEMPT_CREATE_UNKNOWN',
  'ATTEMPT_UNKNOWN',
  'REFUND_UNKNOWN',
  'UNAPPLIED_CAPTURE',
  'AMOUNT_MISMATCH',
  'STATE_CONFLICT',
  'WEBHOOK_UNMATCHED',
  'REFUND_FAILED',
  'REFUND_FAILED_AFTER_SUCCESS',
  'FEE_CURRENCY_MISMATCH',
  'FEE_NOT_REPORTED',
  'PROVIDER_DISPUTE',
] as const;
const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry answers with the case as it is now',
};

function keyOf(key: string | undefined): string {
  if (!key || !KEY_PATTERN.test(key)) {
    throw new ApiError(400, ErrorCode.VALIDATION_FAILED, 'Invalid Idempotency-Key header.', [
      { field: 'Idempotency-Key', issue: 'must be 8-128 characters of [A-Za-z0-9_-:.]' },
    ]);
  }
  return key;
}

const SORTS = ['newest', 'queue'] as const;

class PaymentCasesQuery extends CappedPageQuery {
  @IsOptional() @IsIn(SORTS) sort?: (typeof SORTS)[number];
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
  @IsOptional() @IsIn(KINDS) kind?: (typeof KINDS)[number];
  @IsOptional() @IsUUID() marketId?: string;
}

class PaymentCaseProposeResolutionDto {
  @ApiProperty({ enum: ['PROVIDER_NOT_FOUND'] })
  @IsIn(['PROVIDER_NOT_FOUND'])
  resolution!: 'PROVIDER_NOT_FOUND';
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
  @ApiProperty({ description: '3–500 characters' }) @IsString() @Length(3, 500) note!: string;
}

class ApproveResolutionDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 500) note?: string;
}

class PaymentCaseRejectResolutionDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
  @ApiProperty({ description: '3–500 characters' }) @IsString() @Length(3, 500) note!: string;
}

export class PaymentCaseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: KINDS }) kind!: string;
  @ApiProperty({ enum: ['ATTEMPT', 'REFUND', 'WEBHOOK_EVENT'] }) subjectType!: string;
  @ApiProperty({ format: 'uuid' }) subjectId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) paymentId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '48213907' }) orderNumber!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) marketId!: string | null;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ type: String, nullable: true }) resolution!: string | null;
  @ApiProperty() checkCount!: number;
  @ApiProperty() nextCheckAt!: Date;
  @ApiProperty() firstSeenAt!: Date;
  @ApiProperty({ type: Date, nullable: true }) escalatedAt!: Date | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) proposedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) proposedAt!: Date | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) resolvedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) resolvedAt!: Date | null;
  @ApiProperty() version!: number;
}

export class PaymentCaseDetailDto extends PaymentCaseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Sanitized snapshots: ids, states, codes and amounts only',
  })
  evidence!: unknown;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  resolutionEvidence!: unknown;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) payment!: unknown;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) attempt!: unknown;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) refund!: unknown;
}

export class PaymentCaseRecheckDto {
  @ApiProperty({ enum: ['CONFIRMED', 'PENDING', 'NOT_FOUND', 'INCONCLUSIVE', 'ERROR'] })
  result!: string;
  @ApiProperty({ type: PaymentCaseDetailDto }) case!: PaymentCaseDetailDto;
}

/**
 * The reconciliation queue (ADR-0036 §7.3, §7.4, T-PAYMENT-005). Reading needs \`payments.read\`;
 * acting needs \`payments.reconcile\` and recent authentication. No route here can record a payment
 * or refund as succeeded: that comes only from the provider.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422, 429)
@Controller('admin/payment-cases')
export class AdminPaymentCasesController {
  constructor(
    private readonly cases: PaymentCaseService,
    private readonly orderRefs: OrderParties,
  ) {}

  @Get()
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({
    summary:
      'Reconciliation cases, paged (`meta.nextCursor`): newest first seen first; sort=queue = the unresolved ones, oldest first seen first',
  })
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiQuery({ name: 'kind', required: false, enum: KINDS })
  @ApiQuery({ name: 'marketId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'sort', required: false, enum: SORTS })
  @ApiEnvelopedResponse(PaymentCaseDto, { isArray: true, paged: true })
  async list(@Query() q: PaymentCasesQuery) {
    return this.orderRefs.numberedPage(await this.cases.list(q));
  }

  @Get(':id')
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({ summary: 'One case with its sanitized evidence, subject and money counters' })
  @ApiEnvelopedResponse(PaymentCaseDetailDto)
  async detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.orderRefs.one(await this.cases.detail(id));
  }

  @Post(':id/recheck')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_RECONCILE)
  @RequireRecentAuth()
  @ApiOperation({
    summary:
      'Ask the provider now; only its answer is applied. 429 CASE_CHECKED_RECENTLY, 409 CASE_NOT_CHECKABLE',
  })
  @ApiEnvelopedResponse(PaymentCaseRecheckDto)
  recheck(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cases.recheck(id, { principal, ctx });
  }

  @Post(':id/propose-resolution')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Propose "not found at the provider" (escalated, old enough, repeatedly not found, checked again now). 409 CASE_TOO_YOUNG, CASE_NOT_ENOUGH_NOT_FOUND_CHECKS, PROVIDER_OBJECT_FOUND',
  })
  @ApiEnvelopedResponse(PaymentCaseDetailDto)
  async propose(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: PaymentCaseProposeResolutionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.cases.propose(id, body, keyOf(key), { principal, ctx }));
  }

  @Post(':id/approve-resolution')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Approve (never the proposer): the payment attempt or refund becomes FAILED. 403 FOUR_EYES_REQUIRED, 409 PROVIDER_OBJECT_FOUND',
  })
  @ApiEnvelopedResponse(PaymentCaseDetailDto)
  async approve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ApproveResolutionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.cases.approve(id, body, keyOf(key), { principal, ctx }));
  }

  @Post(':id/reject-resolution')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Reject a proposal (never the proposer; a note is required)' })
  @ApiEnvelopedResponse(PaymentCaseDetailDto)
  async reject(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: PaymentCaseRejectResolutionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.cases.reject(id, body, keyOf(key), { principal, ctx }));
  }
}
