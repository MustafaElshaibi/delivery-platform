import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateIf,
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
import { PayoutRulesService } from '../application/payout-rules.service.js';
import { PAYOUT_SCOPES, PAYOUT_STRATEGIES } from '../domain/payout-rules.js';

const MINOR = /^[0-9]{1,16}$/;

export class CreatePayoutRuleDto {
  @ApiProperty({
    enum: PAYOUT_SCOPES,
    description: 'Precedence: SERVICE_AREA (delivery zone) > CITY > MARKET',
  })
  @IsIn(PAYOUT_SCOPES)
  scope!: (typeof PAYOUT_SCOPES)[number];
  @ApiProperty({ format: 'uuid', description: 'Id of the service area, city or market' })
  @IsUUID()
  scopeId!: string;
  @ApiProperty({
    enum: PAYOUT_STRATEGIES,
    description:
      'FIXED: baseMinor per delivery. BASE_PLUS_DISTANCE: baseMinor + perKmMinor per straight-line km from the branch to the drop-off (distance part rounded half up)',
  })
  @IsIn(PAYOUT_STRATEGIES)
  strategy!: (typeof PAYOUT_STRATEGIES)[number];
  @ApiProperty({ example: '60000', description: 'Minor units of the market currency' })
  @Matches(MINOR)
  baseMinor!: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'BASE_PLUS_DISTANCE only: minor units per km',
  })
  @ValidateIf((o: CreatePayoutRuleDto) => o.strategy === 'BASE_PLUS_DISTANCE')
  @Matches(MINOR)
  perKmMinor?: string | null;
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
}

export class PayoutRuleDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ enum: PAYOUT_SCOPES }) scope!: string;
  @ApiProperty({ format: 'uuid' }) scopeId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: PAYOUT_STRATEGIES }) strategy!: string;
  @ApiProperty({ description: 'Minor units' }) baseMinor!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Minor units per km' })
  perKmMinor!: string | null;
  @ApiProperty() validFrom!: Date;
  @ApiProperty({ type: Date, nullable: true }) validUntil!: Date | null;
  @ApiProperty() fixture!: boolean;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() createdAt!: Date;
}

class PayoutRuleScopeCityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
}

class PayoutRuleScopeAreaDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty() active!: boolean;
}

export class PayoutScopeOptionsDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() marketName!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2 }) currencyExponent!: number;
  @ApiProperty({ type: [PayoutRuleScopeCityDto] }) cities!: PayoutRuleScopeCityDto[];
  @ApiProperty({ type: [PayoutRuleScopeAreaDto] }) areas!: PayoutRuleScopeAreaDto[];
}

/**
 * Courier payout rules (T-DELIVERY-010, D-011). Staff read them; Finance (policies.finance.manage)
 * adds versions and retires them. Values never change: send a new version. Every change is audited.
 * The pay already shown on an offer or fixed on an assignment never changes.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/courier-payout-rules')
export class AdminPayoutRulesController {
  constructor(private readonly rules: PayoutRulesService) {}

  @Get()
  @RequirePermissions(Permission.POLICIES_READ)
  @ApiOperation({ summary: 'Courier payout rules of a market, all versions' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(PayoutRuleDto, { isArray: true })
  list(@Query('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.rules.list(marketId);
  }

  @Get('scopes')
  @RequirePermissions(Permission.POLICIES_READ)
  @ApiOperation({ summary: 'The market, its cities and delivery zones, for choosing a rule scope' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(PayoutScopeOptionsDto)
  scopes(@Query('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.rules.scopeOptions(marketId);
  }

  @RequireRecentAuth()
  @Post()
  @RequirePermissions(Permission.POLICIES_FINANCE_MANAGE)
  @ApiOperation({ summary: 'Add a courier payout rule version for a zone, city or market' })
  @ApiEnvelopedResponse(PayoutRuleDto, { status: 201 })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreatePayoutRuleDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.create(
      { ...body, validFrom: body.validFrom ? new Date(body.validFrom) : undefined },
      { principal, ctx },
    );
  }

  @RequireRecentAuth()
  @Post(':ruleId/retire')
  @HttpCode(200)
  @RequirePermissions(Permission.POLICIES_FINANCE_MANAGE)
  @ApiOperation({ summary: 'End a courier payout rule now (its values stay in history)' })
  @ApiEnvelopedResponse(PayoutRuleDto)
  retire(
    @CurrentPrincipal() principal: Principal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.retire(ruleId, { principal, ctx });
  }
}
