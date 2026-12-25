import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { ReviewListings } from '../application/review-listings.service.js';
import { MerchantReviewPageDto, ReviewPageQueryDto } from './review.dto.js';
import { OrderParties } from '../../ordering/ordering.public.js';

/** A branch's reviews for its members (branch scope, `reviews.view`). Read only. */
@ApiTags('merchant-portal')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('merchant/stores/:storeId/reviews')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantReviewsController {
  constructor(
    private readonly listings: ReviewListings,
    private readonly orderRefs: OrderParties,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Visible reviews of one of my branches, newest first: order, store rating and comment. No customer details, no courier rating',
  })
  @ApiEnvelopedResponse(MerchantReviewPageDto)
  async list(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() query: ReviewPageQueryDto,
  ) {
    const page = await this.listings.forMember(p, storeId, query);
    return { ...page, items: await this.orderRefs.numbered(page.items) };
  }
}
