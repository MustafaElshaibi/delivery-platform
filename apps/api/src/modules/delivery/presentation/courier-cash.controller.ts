import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { CourierCashService } from '../application/courier-cash.service.js';

class CashHandoverRowDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ format: 'uuid' }) receivedBy!: string;
  @ApiProperty() createdAt!: Date;
}

export class CourierCashDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ enum: ['PLATFORM', 'MERCHANT'] }) kind!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The merchant of a merchant courier (also after the employment ended)',
  })
  employerName!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Collected on delivery, ever (minor units)' })
  collectedMinor!: string;
  @ApiProperty({ description: 'Handed in, ever' }) handedInMinor!: string;
  @ApiProperty({ description: 'Cash in hand: collected − handed in − declared short' })
  heldMinor!: string;
  @ApiProperty({ description: 'Declared short and not resolved yet (counts toward the limit)' })
  openShortageMinor!: string;
  @ApiProperty({
    description: 'courier_cash_in_hand in the books (lower for cash collected before the books)',
  })
  booksMinor!: string;
  @ApiProperty({ description: 'Expected cash of deliveries in progress' })
  activeExpectedMinor!: string;
  @ApiProperty({ description: 'held + open shortages + in progress' }) exposureMinor!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Effective limit; null = none configured, so no cash deliveries',
  })
  limitMinor!: string | null;
  @ApiProperty({ type: String, enum: ['COURIER', 'MARKET'], nullable: true })
  limitSource!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The market default limit' })
  marketLimitMinor!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "The courier's own override" })
  courierLimitMinor!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Limit − exposure; negative when over the limit; null without a limit',
  })
  remainingMinor!: string | null;
  @ApiProperty({ type: CashHandoverRowDto, isArray: true }) handovers!: CashHandoverRowDto[];
}

export class CashHandoverDto {
  @ApiProperty({ example: '500000', description: 'Minor units of the market currency' })
  @IsString()
  @Matches(/^[1-9][0-9]{0,15}$/)
  amountMinor!: string;
  @ApiPropertyOptional({ description: 'Receipt number or remark' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

export class CloseCashDto {
  @ApiProperty({
    example: '300000',
    description:
      'Cash counted and received now (minor units, may be 0); the rest of what the courier holds is declared short',
  })
  @IsString()
  @Matches(/^(0|[1-9][0-9]{0,15})$/)
  countedMinor!: string;
  @ApiProperty({
    example: '320000',
    description:
      'The cash in hand shown when counting (heldMinor); 409 CASH_CHANGED if it changed since, so cash collected later is never declared short',
  })
  @IsString()
  @Matches(/^(0|[1-9][0-9]{0,15})$/)
  expectedHeldMinor!: string;
  @ApiPropertyOptional({ description: 'Required (3–500 characters) when something is short' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  reason?: string;
}

const RESOLUTIONS = ['COURIER_RESPONSIBLE', 'WRITE_OFF', 'NO_LEDGER_EFFECT'] as const;
const STATUSES = ['OPEN', 'PROPOSED', 'RESOLVED'] as const;

export class ProposeResolutionDto {
  @ApiProperty({
    enum: RESOLUTIONS,
    description: 'NO_LEDGER_EFFECT is the only resolution of a MERCHANT-custody difference',
  })
  @IsIn(RESOLUTIONS)
  resolution!: (typeof RESOLUTIONS)[number];
  @ApiProperty({ description: '3–500 characters' })
  @IsString()
  @Length(0, 500)
  reason!: string;
}

export class RejectResolutionDto {
  @ApiPropertyOptional({ description: 'Why (kept in the audit log)' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  reason?: string;
}

export class CashDiscrepancyDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({
    enum: [
      'CUSTOMER_COLLECTION_SHORTAGE',
      'OVERPAYMENT_KEPT',
      'DISPUTED_COLLECTION',
      'COURIER_REMITTANCE_SHORTAGE',
    ],
  })
  kind!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({
    enum: ['PLATFORM', 'MERCHANT'],
    description: 'Whose cash: MERCHANT differences post nothing',
  })
  custody!: string;
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() courierName!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) paymentId!: string | null;
  @ApiProperty({ description: 'Due (collection) or held (remittance)' }) expectedMinor!: string;
  @ApiProperty({ description: 'Collected, or counted at the close' }) collectedMinor!: string;
  @ApiProperty({ description: 'collected − expected (negative = short)' })
  differenceMinor!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) recordedBy!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: String, nullable: true, enum: RESOLUTIONS })
  proposedResolution!: string | null;
  @ApiProperty({ type: String, nullable: true }) proposalReason!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) proposedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) proposedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true, enum: RESOLUTIONS }) resolution!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) resolvedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) resolvedAt!: Date | null;
}

class ReconciliationRowDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() courierName!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() collectedMinor!: string;
  @ApiProperty() handedInMinor!: string;
  @ApiProperty() heldMinor!: string;
  @ApiProperty({ description: 'courier_cash_in_hand in the books' }) booksMinor!: string;
  @ApiProperty({
    description: 'books − held; non-zero for cash collected before the books (not a shortage)',
  })
  differenceMinor!: string;
  @ApiProperty() openShortageMinor!: string;
  @ApiProperty({ type: Date, nullable: true }) oldestHeldAt!: Date | null;
  @ApiProperty({ description: 'Cash held longer than the remittance policy allows' })
  overdue!: boolean;
}

export class ReconciliationDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Policy courier.cash_remittance' }) dueAfterHours!: number;
  @ApiProperty({ type: [ReconciliationRowDto] }) rows!: ReconciliationRowDto[];
}

export class ReconciliationDayDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() courierName!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ example: '2026-11-27' }) businessDate!: string;
  @ApiProperty({ example: 'Asia/Aden' }) timezone!: string;
  @ApiProperty() heldMinor!: string;
  @ApiProperty() booksMinor!: string;
  @ApiProperty() openShortageMinor!: string;
  @ApiProperty({ type: Date, nullable: true }) oldestHeldAt!: Date | null;
  @ApiProperty() dueAfterHours!: number;
  @ApiProperty() overdue!: boolean;
  @ApiProperty() createdAt!: Date;
}

class DiscrepancyQuery {
  @IsUUID()
  marketId!: string;
  @IsOptional()
  @IsIn(STATUSES)
  status?: (typeof STATUSES)[number];
  @IsOptional()
  @IsUUID()
  courierId?: string;
}

class DayQuery {
  @IsUUID()
  marketId!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;
}

/** A courier's cash custody (D-012): cash in hand, limit and handovers. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 422)
@Controller('admin/couriers/:courierId/cash')
export class AdminCourierCashController {
  constructor(private readonly cash: CourierCashService) {}

  @Get()
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({ summary: 'Cash in hand, deliveries in progress, effective limit, handovers' })
  @ApiEnvelopedResponse(CourierCashDto)
  view(@Param('courierId', new ParseUUIDPipe()) courierId: string) {
    return this.cash.view(courierId);
  }

  @Post('handovers')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Record cash the courier handed in (never more than held; audited, append-only)',
  })
  @ApiEnvelopedResponse(CourierCashDto)
  handover(
    @CurrentPrincipal() principal: Principal,
    @Param('courierId', new ParseUUIDPipe()) courierId: string,
    @Body() body: CashHandoverDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.recordHandover(courierId, body, { principal, ctx });
  }

  @Post('close')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @RequireRecentAuth()
  @ApiOperation({
    summary:
      "Close the courier's cash: the counted amount is handed in, anything missing is a remittance shortage (reason required) pending review",
  })
  @ApiEnvelopedResponse(CourierCashDto)
  close(
    @CurrentPrincipal() principal: Principal,
    @Param('courierId', new ParseUUIDPipe()) courierId: string,
    @Body() body: CloseCashDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.close(courierId, body, { principal, ctx });
  }
}

/**
 * Courier cash reconciliation (T-SETTLEMENT-003): cash differences and their four-eyes review,
 * the books-vs-cash view and the daily records. Reading needs courier_cash.read; proposing,
 * approving and rejecting need courier_cash.record, and the approver is never the proposer.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
export class AdminCashReconciliationController {
  constructor(private readonly cash: CourierCashService) {}

  @Get('cash-discrepancies')
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({ summary: 'Cash differences of a market (newest first, at most 200)' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiQuery({ name: 'courierId', required: false, format: 'uuid' })
  @ApiEnvelopedResponse(CashDiscrepancyDto, { isArray: true })
  discrepancies(@Query() q: DiscrepancyQuery) {
    return this.cash.discrepancies(q);
  }

  @Post('cash-discrepancies/:id/propose')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Propose how a difference is settled (a different person approves)' })
  @ApiEnvelopedResponse(CashDiscrepancyDto)
  propose(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ProposeResolutionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.decide(id, 'propose', body, { principal, ctx });
  }

  @Post('cash-discrepancies/:id/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Approve the proposed settlement (not the proposer); posts it in the books',
  })
  @ApiEnvelopedResponse(CashDiscrepancyDto)
  approve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.decide(id, 'approve', {}, { principal, ctx });
  }

  @Post('cash-discrepancies/:id/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Reject the proposed settlement (not the proposer); back to open' })
  @ApiEnvelopedResponse(CashDiscrepancyDto)
  reject(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: RejectResolutionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.decide(id, 'reject', body, { principal, ctx });
  }

  @Get('cash-reconciliation')
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({
    summary: 'Per courier: cash in hand next to the books, open shortages, oldest cash, overdue',
  })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(ReconciliationDto)
  reconciliation(@Query('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.cash.reconciliation(marketId);
  }

  @Get('cash-reconciliation/days')
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({ summary: 'Daily reconciliation records of a market for one local day' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiQuery({ name: 'date', example: '2026-11-27', description: 'Local business day (YYYY-MM-DD)' })
  @ApiEnvelopedResponse(ReconciliationDayDto, { isArray: true })
  days(@Query() q: DayQuery) {
    return this.cash.days(q.marketId, q.date);
  }
}
