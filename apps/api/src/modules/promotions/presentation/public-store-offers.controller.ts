import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { PublicStoreOffers } from '../application/public-store-offers.service.js';
import { PublicStoreOfferDto } from './promotion.dto.js';

@ApiTags('stores')
@ApiErrorResponses(400, 404)
@Controller('stores')
@Public()
export class PublicStoreOffersController {
  constructor(private readonly offers: PublicStoreOffers) {}

  @Get(':storeId/offers')
  @ApiOperation({ summary: 'Names of a visible branch’s running offers' })
  @ApiEnvelopedResponse(PublicStoreOfferDto, { isArray: true })
  list(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.offers.list(storeId);
  }
}
