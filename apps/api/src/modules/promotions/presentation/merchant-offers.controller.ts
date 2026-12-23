import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CAPPED_PAGE_SIZE, CappedPageQuery } from '../../../platform/http/paging.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { StoreOffersService } from '../application/store-offers.service.js';
import { CreateOfferDto, OfferBudgetDto, OfferVersionDto, PromotionDto } from './promotion.dto.js';

/** A branch's own offers (ADR-0048): owners and managers; outside their branches it is 404. */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('merchant/stores/:storeId/offers')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantOffersController {
  constructor(private readonly offers: StoreOffersService) {}

  @Get()
  @ApiOperation({ summary: 'Offers of my branch, newest first, paged (`meta.nextCursor`)' })
  @ApiEnvelopedResponse(PromotionDto, { isArray: true, paged: true })
  list(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() query: CappedPageQuery,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.list({ principal, ctx }, storeId, {
      cursor: query.cursor,
      limit: query.limit ?? CAPPED_PAGE_SIZE,
    });
  }

  @Get(':offerId')
  @ApiOperation({ summary: 'One offer of my branch, with what is reserved and spent' })
  @ApiEnvelopedResponse(PromotionDto)
  view(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.view({ principal, ctx }, storeId, offerId);
  }

  @Post()
  @ApiOperation({
    summary:
      'Draft an offer (the store pays for it). 422 PROMOTION_LIMITS_NOT_CONFIGURED, PROMOTION_OVER_LIMIT',
  })
  @ApiEnvelopedResponse(PromotionDto, { status: 201 })
  create(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: CreateOfferDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.create({ principal, ctx }, storeId, body);
  }

  @Post(':offerId/activate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Activate a draft; its terms are then fixed' })
  @ApiEnvelopedResponse(PromotionDto)
  activate(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Body() body: OfferVersionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.move({ principal, ctx }, storeId, offerId, 'activate', body.expectedVersion);
  }

  @Post(':offerId/pause')
  @HttpCode(200)
  @ApiOperation({ summary: 'Pause a running offer' })
  @ApiEnvelopedResponse(PromotionDto)
  pause(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Body() body: OfferVersionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.move({ principal, ctx }, storeId, offerId, 'pause', body.expectedVersion);
  }

  @Post(':offerId/resume')
  @HttpCode(200)
  @ApiOperation({ summary: 'Resume a paused offer' })
  @ApiEnvelopedResponse(PromotionDto)
  resume(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Body() body: OfferVersionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.move({ principal, ctx }, storeId, offerId, 'resume', body.expectedVersion);
  }

  @Post(':offerId/end')
  @HttpCode(200)
  @ApiOperation({ summary: 'End an offer for good' })
  @ApiEnvelopedResponse(PromotionDto)
  end(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Body() body: OfferVersionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.move({ principal, ctx }, storeId, offerId, 'end', body.expectedVersion);
  }

  @Post(':offerId/budget')
  @HttpCode(200)
  @ApiOperation({ summary: 'Raise the budget of an offer that has one' })
  @ApiEnvelopedResponse(PromotionDto)
  budget(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Body() body: OfferBudgetDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.raiseBudget({ principal, ctx }, storeId, offerId, body);
  }
}
