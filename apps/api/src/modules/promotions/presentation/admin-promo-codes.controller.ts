import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CAPPED_PAGE_SIZE } from '../../../platform/http/paging.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { PromoCodesService } from '../application/promo-codes.service.js';
import {
  CreatePromoCodeDto,
  PromoCodeActionDto,
  PromoCodeBudgetDto,
  PromoCodeDetailDto,
  PromoCodesQuery,
  PromotionDto,
} from './promotion.dto.js';

/** Platform promo codes (ADR-0048): the platform pays for them. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/promo-codes')
export class AdminPromoCodesController {
  constructor(private readonly codes: PromoCodesService) {}

  @Get()
  @RequirePermissions(Permission.PROMOTIONS_READ)
  @ApiOperation({ summary: 'Promo codes, newest first, paged (`meta.nextCursor`)' })
  @ApiEnvelopedResponse(PromotionDto, { isArray: true, paged: true })
  list(@Query() query: PromoCodesQuery) {
    return this.codes.list({ ...query, limit: query.limit ?? CAPPED_PAGE_SIZE });
  }

  @Get(':codeId')
  @RequirePermissions(Permission.PROMOTIONS_READ)
  @ApiOperation({ summary: 'One code, with what is reserved and spent, in all and per store' })
  @ApiEnvelopedResponse(PromoCodeDetailDto)
  view(@Param('codeId', new ParseUUIDPipe()) id: string) {
    return this.codes.view(id);
  }

  @Post()
  @RequirePermissions(Permission.PROMOTIONS_MANAGE)
  @ApiOperation({ summary: 'Draft a code. 409 PROMO_CODE_IN_USE' })
  @ApiEnvelopedResponse(PromotionDto, { status: 201 })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreatePromoCodeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.codes.create({ principal, ctx }, body);
  }

  @Post(':codeId/activate')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_APPROVE)
  @RequireRecentAuth()
  @ApiOperation({
    summary:
      'Activate a draft. 422 PROMOTION_LIMITS_NOT_CONFIGURED, PROMOTION_OVER_LIMIT; 403 FOUR_EYES_REQUIRED',
  })
  @ApiEnvelopedResponse(PromotionDto)
  activate(
    @CurrentPrincipal() principal: Principal,
    @Param('codeId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeActionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.codes.move({ principal, ctx }, id, 'activate', body);
  }

  @Post(':codeId/resume')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_APPROVE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Resume a paused code (approved like an activation)' })
  @ApiEnvelopedResponse(PromotionDto)
  resume(
    @CurrentPrincipal() principal: Principal,
    @Param('codeId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeActionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.codes.move({ principal, ctx }, id, 'resume', body);
  }

  @Post(':codeId/budget')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_APPROVE)
  @RequireRecentAuth()
  @ApiOperation({
    summary:
      'Raise the budget, up to the own-approval amount. 422 PROMOTION_RAISE_NEEDS_NEW_CODE above it',
  })
  @ApiEnvelopedResponse(PromotionDto)
  budget(
    @CurrentPrincipal() principal: Principal,
    @Param('codeId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeBudgetDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.codes.raiseBudget({ principal, ctx }, id, body);
  }

  @Post(':codeId/pause')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_MANAGE)
  @ApiOperation({ summary: 'Pause a running code' })
  @ApiEnvelopedResponse(PromotionDto)
  pause(
    @CurrentPrincipal() principal: Principal,
    @Param('codeId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeActionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.codes.move({ principal, ctx }, id, 'pause', body);
  }

  @Post(':codeId/end')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_MANAGE)
  @ApiOperation({ summary: 'End a code for good' })
  @ApiEnvelopedResponse(PromotionDto)
  end(
    @CurrentPrincipal() principal: Principal,
    @Param('codeId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeActionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.codes.move({ principal, ctx }, id, 'end', body);
  }
}
