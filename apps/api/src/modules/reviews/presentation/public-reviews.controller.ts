import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { ReviewListings } from '../application/review-listings.service.js';
import { PublicReviewsDto } from './review.dto.js';

@ApiTags('stores')
@ApiErrorResponses(400, 404)
@Controller('stores')
@Public()
export class PublicReviewsController {
  constructor(private readonly listings: ReviewListings) {}

  @Get(':storeId/reviews')
  @ApiOperation({
    summary:
      'A visible branch’s rating and, where the policy allows, its newest comments without authors',
  })
  @ApiEnvelopedResponse(PublicReviewsDto)
  get(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.listings.publicReviews(storeId);
  }
}
