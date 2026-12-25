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
import { CashRefundsService } from '../application/cash-refunds.service.js';
import { DISBURSEMENT_CHANNELS } from '../domain/cash-refunds.js';
import { IDEMPOTENCY, keyOf } from './admin-refunds.controller.js';
import { EvidenceLinkDto } from '../../../platform/http/evidence-link.dto.js';
import { OrderParties } from '../../ordering/ordering.public.js';

const REFUND_STATUSES = ['REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED'] as const;
const DISBURSEMENT_STATUSES = ['RECORDED', 'CONFIRMED', 'REJECTED'] as const;

class RecordDisbursementDto {
  @ApiProperty({ enum: DISBURSEMENT_CHANNELS })
  @IsIn(DISBURSEMENT_CHANNELS)
  channel!: (typeof DISBURSEMENT_CHANNELS)[number];
  @ApiProperty({
    format: 'uuid',
    description: 'A finished REFUND_EVIDENCE upload by the same account',
  })
  @IsUUID()
  evidenceFileId!: string;
}

class ConfirmDisbursementDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
}

class RejectDisbursementDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
  @ApiProperty({ description: '3–500 characters' }) @IsString() @Length(3, 500) reason!: string;
}

class CashRefundsQuery extends CappedPageQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsIn(REFUND_STATUSES) status?: (typeof REFUND_STATUSES)[number];
}

export class RefundDisbursementDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) refundId!: string;
  @ApiProperty({ enum: DISBURSEMENT_CHANNELS }) channel!: string;
  @ApiProperty({ enum: DISBURSEMENT_STATUSES }) status!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'The refund amount' }) amountMinor!: string;
  @ApiProperty({ description: 'What the customer receives (handover: rounded up)' })
  paidMinor!: string;
  @ApiProperty() roundingMinor!: string;
  @ApiProperty({ format: 'uuid' }) evidenceFileId!: string;
  @ApiProperty({ format: 'uuid' }) recordedBy!: string;
  @ApiProperty() recordedAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) confirmedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) confirmedAt!: Date | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) rejectedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) rejectedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) rejectionReason!: string | null;
  @ApiProperty() version!: number;
}

export class CashRefundDto {
  @ApiProperty({ format: 'uuid' }) refundId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ description: 'What a cash handover would give (rounded up, D-043)' })
  cashHandoverMinor!: string;
  @ApiProperty({ enum: REFUND_STATUSES }) status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) supersedesRefundId!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: RefundDisbursementDto, nullable: true })
  disbursement!: RefundDisbursementDto | null;
}

/**
 * Paying cash refunds (ADR-0036 §6.4, T-PAYMENT-004 S7). Recording and deciding need recent
 * authentication; nobody confirms or rejects what they recorded, whatever their role.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
export class AdminCashRefundsController {
  constructor(
    private readonly cashRefunds: CashRefundsService,
    private readonly orderRefs: OrderParties,
  ) {}

  @Get('cash-refunds')
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({
    summary: 'Cash refunds and their disbursements, newest first, paged (`meta.nextCursor`)',
  })
  @ApiQuery({ name: 'status', required: false, enum: REFUND_STATUSES })
  @ApiEnvelopedResponse(CashRefundDto, { isArray: true, paged: true })
  async list(@Query() q: CashRefundsQuery) {
    return this.orderRefs.numberedPage(await this.cashRefunds.list(q));
  }

  @Post('refunds/:refundId/disbursement')
  @RequirePermissions(Permission.REFUNDS_DISBURSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Record the handover or bank transfer of a cash refund (nothing is final until a different person confirms; 409 DISBURSEMENT_EXISTS, 422 EVIDENCE_NOT_ATTACHABLE)',
  })
  @ApiEnvelopedResponse(RefundDisbursementDto, { status: 201 })
  record(
    @CurrentPrincipal() principal: Principal,
    @Param('refundId', new ParseUUIDPipe()) refundId: string,
    @Body() body: RecordDisbursementDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cashRefunds.record(refundId, body, keyOf(key), { principal, ctx });
  }

  @Post('refund-disbursements/:id/confirm')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_DISBURSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary: 'Confirm (never the recorder): the refund SUCCEEDED and the payment is posted',
  })
  @ApiEnvelopedResponse(RefundDisbursementDto)
  confirm(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ConfirmDisbursementDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cashRefunds.confirm(id, body, keyOf(key), { principal, ctx });
  }

  @Post('refund-disbursements/:id/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_DISBURSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Reject (never the recorder): the refund FAILED; the liability stays until a new cash proposal supersedes it',
  })
  @ApiEnvelopedResponse(RefundDisbursementDto)
  reject(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: RejectDisbursementDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cashRefunds.reject(id, body, keyOf(key), { principal, ctx });
  }

  @Get('refund-disbursements/:id/evidence')
  @RequirePermissions(Permission.REFUNDS_DISBURSE)
  @ApiOperation({ summary: 'A 5-minute link to the evidence file (audited)' })
  @ApiEnvelopedResponse(EvidenceLinkDto)
  evidence(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cashRefunds.evidence(id, { principal, ctx });
  }
}
