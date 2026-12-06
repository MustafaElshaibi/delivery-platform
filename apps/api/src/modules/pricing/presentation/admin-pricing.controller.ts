import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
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
import { CommissionInspectionService } from '../application/commission-inspection.service.js';
import { PricingRulesService } from '../application/pricing-rules.service.js';
import {
  CreateCommissionRuleDto,
  CreateDeliveryFeeRuleDto,
  EffectiveCommissionDto,
  PricingScopeOptionsDto,
  RuleDto,
} from './pricing.dto.js';

/**
 * Versioned delivery-fee and commission rules (T-PRICING-003, D-011). Values never change: send a
 * new version, retire the old one. Every change is audited. No commercial value is approved yet;
 * production uses only what authorised staff enter here.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 422)
@Controller('admin/pricing')
@RequirePermissions(Permission.PRICING_MANAGE)
export class AdminPricingController {
  constructor(
    private readonly rules: PricingRulesService,
    private readonly inspection: CommissionInspectionService,
  ) {}

  @Get('scopes')
  @ApiOperation({ summary: 'What a rule of this market can apply to, with its currency' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(PricingScopeOptionsDto)
  scopes(@Query('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.inspection.scopes(marketId);
  }

  @Get('commission-effective')
  @ApiOperation({ summary: 'The commission rule that applies to a branch now, level by level' })
  @ApiQuery({ name: 'storeId', format: 'uuid' })
  @ApiQuery({ name: 'serviceAreaId', format: 'uuid', required: false })
  @ApiEnvelopedResponse(EffectiveCommissionDto)
  effective(
    @Query('storeId', new ParseUUIDPipe()) storeId: string,
    @Query('serviceAreaId', new ParseUUIDPipe({ optional: true })) serviceAreaId?: string,
  ) {
    return this.inspection.effective(storeId, serviceAreaId ?? null);
  }

  @Get('rules')
  @ApiOperation({ summary: 'Delivery-fee and commission rules of a market, all versions' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(RuleDto, { isArray: true })
  list(@Query('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.rules.list(marketId);
  }

  @RequireRecentAuth()
  @Post('delivery-fee-rules')
  @ApiOperation({ summary: 'Add a delivery-fee rule version for a scope' })
  @ApiEnvelopedResponse(RuleDto, { status: 201 })
  createDeliveryFee(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateDeliveryFeeRuleDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.createDeliveryFeeRule(
      { ...body, validFrom: body.validFrom ? new Date(body.validFrom) : undefined },
      { principal, ctx },
    );
  }

  @RequireRecentAuth()
  @Post('commission-rules')
  @ApiOperation({ summary: 'Add a commission rule version for a scope' })
  @ApiEnvelopedResponse(RuleDto, { status: 201 })
  createCommission(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateCommissionRuleDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.createCommissionRule(
      {
        ...body,
        validFrom: body.validFrom ? new Date(body.validFrom) : undefined,
        validUntil: body.validUntil ? new Date(body.validUntil) : undefined,
      },
      { principal, ctx },
    );
  }

  @RequireRecentAuth()
  @Post('delivery-fee-rules/:ruleId/retire')
  @HttpCode(200)
  @ApiOperation({ summary: 'End a delivery-fee rule now (its values stay in history)' })
  @ApiEnvelopedResponse(RuleDto)
  retireDeliveryFee(
    @CurrentPrincipal() principal: Principal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.retire('DELIVERY_FEE', ruleId, { principal, ctx });
  }

  @RequireRecentAuth()
  @Post('commission-rules/:ruleId/retire')
  @HttpCode(200)
  @ApiOperation({ summary: 'End a commission rule now (its values stay in history)' })
  @ApiEnvelopedResponse(RuleDto)
  retireCommission(
    @CurrentPrincipal() principal: Principal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.rules.retire('COMMISSION', ruleId, { principal, ctx });
  }
}
