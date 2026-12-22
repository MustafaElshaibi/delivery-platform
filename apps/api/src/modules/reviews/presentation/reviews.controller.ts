import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CustomerReviews } from '../application/customer-reviews.service.js';
import { OwnReviewStateDto, PutReviewDto } from './review.dto.js';

/** The customer's review of their own order. Another customer's order is 404. */
@ApiTags('reviews')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('orders/:orderId/review')
@RequirePermissions(Permission.ORDERS_OWN)
export class ReviewsController {
  constructor(private readonly reviews: CustomerReviews) {}

  @Get()
  @ApiOperation({ summary: 'My review of one of my orders and whether I may write or edit it' })
  @ApiEnvelopedResponse(OwnReviewStateDto)
  get(@CurrentPrincipal() p: Principal, @Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.reviews.state(p.userId, orderId);
  }

  @Put()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: '8–128 chars; retries replay',
  })
  @ApiOperation({
    summary:
      'Write or edit my review. 422 REVIEW_ORDER_NOT_COMPLETED, REVIEW_ORDER_NOT_DELIVERED, REVIEW_WINDOW_CLOSED, REVIEW_EDIT_WINDOW_CLOSED, REVIEW_HIDDEN, REVIEW_NO_COURIER or REVIEWS_DISABLED',
  })
  @ApiEnvelopedResponse(OwnReviewStateDto)
  put(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: PutReviewDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.reviews.put(p.userId, orderId, body, key ?? '');
  }
}
