import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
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
import { CourierAdditionRulesService } from '../application/courier-addition-rules.service.js';
import { CourierAdditionsService } from '../application/courier-additions.service.js';
import {
  ADDITION_RULE_KINDS,
  ADDITION_SCOPES,
  MANUAL_ADDITION_KINDS,
  MAX_GRACE_MINUTES,
} from '../domain/courier-additions.js';

const POSITIVE_MINOR = /^[1-9][0-9]{0,15}$/;
const STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED'] as const;
const ALL_KINDS = [...ADDITION_RULE_KINDS, ...MANUAL_ADDITION_KINDS] as const;

export class CreateAdditionRuleDto {
  @ApiProperty({ enum: ADDITION_RULE_KINDS })
  @IsIn(ADDITION_RULE_KINDS)
  kind!: (typeof ADDITION_RULE_KINDS)[number];
  @ApiProperty({
    enum: ADDITION_SCOPES,
    description:
      'Precedence: COURIER > SERVICE_AREA (delivery zone) > CITY > MARKET. A COURIER rate is ' +
      'proposed and applies once a second person approves it',
  })
  @IsIn(ADDITION_SCOPES)
  scope!: (typeof ADDITION_SCOPES)[number];
  @ApiProperty({ format: 'uuid', description: 'Id of the courier, service area, city or market' })
  @IsUUID()
  scopeId!: string;
  @ApiPropertyOptional({
    type: String,
    description: 'FAILED_DELIVERY and RETURN_TRIP: minor units paid once',
  })
  @IsOptional()
  @Matches(POSITIVE_MINOR)
  fixedMinor?: string;
  @ApiPropertyOptional({
    type: String,
    description: 'WAITING_TIME: minor units per whole minute beyond the grace period',
  })
  @IsOptional()
  @Matches(POSITIVE_MINOR)
  perMinuteMinor?: string;
  @ApiPropertyOptional({ description: 'WAITING_TIME: minutes not paid', example: 10 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_GRACE_MINUTES)
  graceMinutes?: number;
  @ApiPropertyOptional({ type: String, description: 'WAITING_TIME: most paid per delivery' })
  @IsOptional()
  @Matches(POSITIVE_MINOR)
  capMinor?: string;
  @ApiPropertyOptional({ description: 'Default now; never in the past' })
  @IsOptional()
  @IsDateString()
  validFrom?: string;
  @ApiPropertyOptional({
    description: 'Illustrative development value; refused and never used in production',
  })
  @IsOptional()
  @IsBoolean()
  fixture?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  note?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'COURIER scope only, and required there',
  })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  reason?: string | null;
}

export class AdditionRuleDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ enum: ADDITION_RULE_KINDS }) kind!: string;
  @ApiProperty({ enum: ADDITION_SCOPES }) scope!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Courier rates: why' })
  reason!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) proposedBy!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
  @ApiProperty({ format: 'uuid' }) scopeId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ type: String, nullable: true }) fixedMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) perMinuteMinor!: string | null;
  @ApiProperty({ type: Number, nullable: true }) graceMinutes!: number | null;
  @ApiProperty({ type: String, nullable: true }) capMinor!: string | null;
  @ApiProperty() validFrom!: Date;
  @ApiProperty({ type: Date, nullable: true }) validUntil!: Date | null;
  @ApiProperty() fixture!: boolean;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class ProposeAdditionDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The market of the delivery (the amount is in its currency); refused if it differs',
  })
  @IsUUID()
  marketId!: string;
  @ApiProperty({ enum: MANUAL_ADDITION_KINDS })
  @IsIn(MANUAL_ADDITION_KINDS)
  kind!: (typeof MANUAL_ADDITION_KINDS)[number];
  @ApiProperty({ example: '50000', description: 'Minor units of the market currency' })
  @IsString()
  @Matches(POSITIVE_MINOR)
  amountMinor!: string;
  @ApiProperty({ description: '3–500 characters' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class DecideAdditionDto {
  @ApiPropertyOptional({ description: 'Kept with the decision and in the audit log' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

class AdditionsQuery {
  @IsOptional()
  @IsIn(STATUSES)
  status?: (typeof STATUSES)[number];
  @IsOptional()
  @IsUUID()
  courierId?: string;
  @IsOptional()
  @IsIn(STATUSES)
  reversalStatus?: (typeof STATUSES)[number];
}

export class ProposeReversalDto {
  @ApiProperty({ description: '3–500 characters' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class AdditionReversalDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
}

/** What a calculated amount came from, for the audit trail. */
export class AdditionDetailsDto {
  @ApiPropertyOptional() waitedMinutes?: number;
  @ApiPropertyOptional() graceMinutes?: number;
  @ApiPropertyOptional() paidMinutes?: number;
  @ApiPropertyOptional() capped?: boolean;
  @ApiPropertyOptional() resolution?: string;
  @ApiPropertyOptional() responsibleParty?: string;
}

export class CourierAdditionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() currencyExponent!: number;
  @ApiProperty({ enum: ALL_KINDS }) kind!: string;
  @ApiProperty({ description: 'Minor units, always above zero' }) amountMinor!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) ruleId!: string | null;
  @ApiProperty({ type: Number, nullable: true }) ruleVersion!: number | null;
  @ApiProperty({ type: AdditionDetailsDto, nullable: true })
  details!: AdditionDetailsDto | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'Null if calculated' })
  proposedBy!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
  @ApiProperty({ type: AdditionReversalDto, nullable: true })
  reversal!: AdditionReversalDto | null;
  @ApiProperty({ description: 'Approved and not yet posted to the ledger: can be reversed' })
  reversible!: boolean;
}

/**
 * Courier pay additions (T-DELIVERY-012, D-011). Rates (waiting time, failed delivery, return
 * trip) are entered by Finance and versioned; calculated additions appear on their own. Bonuses
 * and adjustments are proposed and decided by different people. Nothing is posted to the ledger.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
export class AdminCourierAdditionsController {
  constructor(
    private readonly rules: CourierAdditionRulesService,
    private readonly additions: CourierAdditionsService,
  ) {}

  @Get('courier-addition-rules')
  @RequirePermissions(Permission.POLICIES_READ)
  @ApiOperation({ summary: 'Courier addition rates of a market, all versions' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(AdditionRuleDto, { isArray: true })
  listRules(@Query('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.rules.list(marketId);
  }

  @RequireRecentAuth()
  @Post('courier-addition-rules')
  @RequirePermissions(Permission.POLICIES_FINANCE_MANAGE)
  @ApiOperation({
    summary: 'Add a rate version for a zone, city or market, or propose one for a courier',
  })
  @ApiEnvelopedResponse(AdditionRuleDto, { status: 201 })
  createRule(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateAdditionRuleDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.create(
      { ...body, validFrom: body.validFrom ? new Date(body.validFrom) : undefined },
      { principal, ctx },
    );
  }

  @RequireRecentAuth()
  @Post('courier-addition-rules/:ruleId/retire')
  @HttpCode(200)
  @RequirePermissions(Permission.POLICIES_FINANCE_MANAGE)
  @ApiOperation({ summary: 'End a courier addition rate now (its values stay in history)' })
  @ApiEnvelopedResponse(AdditionRuleDto)
  retireRule(
    @CurrentPrincipal() principal: Principal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.retire(ruleId, { principal, ctx });
  }

  @RequireRecentAuth()
  @Post('courier-addition-rules/:ruleId/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.POLICIES_FINANCE_MANAGE)
  @ApiOperation({ summary: 'Approve a proposed courier rate (not the proposer)' })
  @ApiEnvelopedResponse(AdditionRuleDto)
  approveRule(
    @CurrentPrincipal() principal: Principal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
    @Body() body: DecideAdditionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.decide(ruleId, 'APPROVED', body.note, { principal, ctx });
  }

  @RequireRecentAuth()
  @Post('courier-addition-rules/:ruleId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.POLICIES_FINANCE_MANAGE)
  @ApiOperation({ summary: 'Reject a proposed courier rate (not the proposer)' })
  @ApiEnvelopedResponse(AdditionRuleDto)
  rejectRule(
    @CurrentPrincipal() principal: Principal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
    @Body() body: DecideAdditionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.decide(ruleId, 'REJECTED', body.note, { principal, ctx });
  }

  @Get('courier-pay-additions')
  @RequirePermissions(Permission.COURIER_PAY_READ)
  @ApiOperation({ summary: 'Courier pay additions (newest first, at most 200)' })
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiQuery({ name: 'courierId', required: false, format: 'uuid' })
  @ApiQuery({ name: 'reversalStatus', required: false, enum: STATUSES })
  @ApiEnvelopedResponse(CourierAdditionDto, { isArray: true })
  list(@Query() q: AdditionsQuery) {
    return this.additions.list({
      status: q.status,
      courierId: q.courierId,
      reversalStatus: q.reversalStatus,
    });
  }

  @Post('courier-pay-additions/:id/reversals')
  @RequirePermissions(Permission.COURIER_PAY_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Propose reversing a whole approved addition (refused once posted to the ledger)',
  })
  @ApiEnvelopedResponse(CourierAdditionDto, { status: 201 })
  proposeReversal(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ProposeReversalDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.additions.proposeReversal(id, body, { principal, ctx });
  }

  @Post('courier-pay-addition-reversals/:id/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_PAY_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Approve a reversal (not the proposer). Record only' })
  @ApiEnvelopedResponse(CourierAdditionDto)
  approveReversal(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: DecideAdditionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.additions.decideReversal(id, 'APPROVED', body.note, { principal, ctx });
  }

  @Post('courier-pay-addition-reversals/:id/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_PAY_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Reject a reversal (not the proposer)' })
  @ApiEnvelopedResponse(CourierAdditionDto)
  rejectReversal(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: DecideAdditionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.additions.decideReversal(id, 'REJECTED', body.note, { principal, ctx });
  }

  @Post('deliveries/:deliveryId/courier-pay-additions')
  @RequirePermissions(Permission.COURIER_PAY_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Propose a bonus or adjustment for the delivery courier (nothing paid)',
  })
  @ApiEnvelopedResponse(CourierAdditionDto, { status: 201 })
  propose(
    @CurrentPrincipal() principal: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Body() body: ProposeAdditionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.additions.propose(deliveryId, body, { principal, ctx });
  }

  @Post('courier-pay-additions/:id/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_PAY_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Approve (not the proposer). Records the decision; no ledger posting' })
  @ApiEnvelopedResponse(CourierAdditionDto)
  approve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: DecideAdditionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.additions.decide(id, 'APPROVED', body.note, { principal, ctx });
  }

  @Post('courier-pay-additions/:id/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_PAY_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Reject (not the proposer)' })
  @ApiEnvelopedResponse(CourierAdditionDto)
  reject(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: DecideAdditionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.additions.decide(id, 'REJECTED', body.note, { principal, ctx });
  }
}
