import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { ReviewListings } from '../application/review-listings.service.js';
import { ReviewModeration } from '../application/review-moderation.service.js';
import {
  AdminReviewDto,
  AdminReviewPageDto,
  AdminReviewsQueryDto,
  ModerateReviewDto,
} from './review.dto.js';

/** Review moderation. Staff hide and restore; nobody rewrites or deletes a review. */
@ApiTags('admin-reviews')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(
    private readonly listings: ReviewListings,
    private readonly moderation: ReviewModeration,
  ) {}

  @Get()
  @RequirePermissions(Permission.REVIEWS_READ)
  @ApiOperation({
    summary: 'Reviews, newest first, filtered by branch, market, store rating or hidden',
  })
  @ApiEnvelopedResponse(AdminReviewPageDto)
  list(@Query() query: AdminReviewsQueryDto) {
    return this.listings.forStaff(query);
  }

  @Post(':reviewId/hide')
  @HttpCode(200)
  @RequirePermissions(Permission.REVIEWS_MODERATE)
  @ApiOperation({
    summary: 'Hide a review from the rating and the lists. 409 REVIEW_ALREADY_HIDDEN',
  })
  @ApiEnvelopedResponse(AdminReviewDto)
  hide(
    @CurrentPrincipal() p: Principal,
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string,
    @Body() body: ModerateReviewDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.moderation.hide(p.userId, reviewId, body.reason, ctx.requestId ?? null);
  }

  @Post(':reviewId/restore')
  @HttpCode(200)
  @RequirePermissions(Permission.REVIEWS_MODERATE)
  @ApiOperation({ summary: 'Show a hidden review again. 409 REVIEW_NOT_HIDDEN' })
  @ApiEnvelopedResponse(AdminReviewDto)
  restore(
    @CurrentPrincipal() p: Principal,
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string,
    @Body() body: ModerateReviewDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.moderation.restore(p.userId, reviewId, body.reason, ctx.requestId ?? null);
  }
}
