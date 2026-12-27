import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { StorePointQueryDto } from '../../merchants/merchants.public.js';
import { PublicStoreOffers } from '../application/public-store-offers.service.js';
import { PublicStoreOfferDto, StoreWithOfferDto } from './promotion.dto.js';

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

@ApiTags('stores')
@ApiErrorResponses(400, 409)
@Controller('store-offers')
@Public()
export class NearbyOffersController {
  constructor(private readonly offers: PublicStoreOffers) {}

  @Get()
  @ApiOperation({
    summary:
      'Stores with a running offer that GET /stores would show at this point: open first, then nearest (409 MARKET_AMBIGUOUS as there)',
  })
  @ApiEnvelopedResponse(StoreWithOfferDto, { isArray: true })
  near(@Query() query: StorePointQueryDto) {
    return this.offers.near({ lat: query.lat, lng: query.lng }, query.marketId);
  }
}
