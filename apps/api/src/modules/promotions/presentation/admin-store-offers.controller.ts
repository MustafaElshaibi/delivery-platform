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
} from '../../identity/identity.public.js';
import { StaffStoreOffersService } from '../application/staff-store-offers.service.js';
import {
  PromoCodeActionDto,
  PromotionDto,
  StaffStoreOfferDto,
  StoreOffersQuery,
} from './promotion.dto.js';

/** Store offers as staff see them (ADR-0048): they can only stop one. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/store-offers')
export class AdminStoreOffersController {
  constructor(private readonly offers: StaffStoreOffersService) {}

  @Get()
  @RequirePermissions(Permission.PROMOTIONS_READ)
  @ApiOperation({ summary: 'Store offers, newest first, paged (`meta.nextCursor`)' })
  @ApiEnvelopedResponse(StaffStoreOfferDto, { isArray: true, paged: true })
  list(@Query() query: StoreOffersQuery) {
    return this.offers.list({ ...query, limit: query.limit ?? CAPPED_PAGE_SIZE });
  }

  @Post(':offerId/pause')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_MANAGE)
  @ApiOperation({ summary: 'Pause an offer so that the store cannot resume it' })
  @ApiEnvelopedResponse(PromotionDto)
  pause(
    @CurrentPrincipal() principal: Principal,
    @Param('offerId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeActionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.act({ principal, ctx }, id, 'pause', body);
  }

  @Post(':offerId/release')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_MANAGE)
  @ApiOperation({ summary: 'Lift the staff pause; the offer stays paused until the store resumes' })
  @ApiEnvelopedResponse(PromotionDto)
  release(
    @CurrentPrincipal() principal: Principal,
    @Param('offerId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeActionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.act({ principal, ctx }, id, 'release', body);
  }

  @Post(':offerId/end')
  @HttpCode(200)
  @RequirePermissions(Permission.PROMOTIONS_MANAGE)
  @ApiOperation({ summary: 'End an offer for good' })
  @ApiEnvelopedResponse(PromotionDto)
  end(
    @CurrentPrincipal() principal: Principal,
    @Param('offerId', new ParseUUIDPipe()) id: string,
    @Body() body: PromoCodeActionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.offers.act({ principal, ctx }, id, 'end', body);
  }
}
