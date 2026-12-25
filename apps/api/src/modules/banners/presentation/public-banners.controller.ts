import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { StorePointQueryDto } from '../../merchants/merchants.public.js';
import { PublicBanners } from '../application/public-banners.js';
import { PublicBannerDto } from './banner.dto.js';

/** The banners of the customer home (T-CONTENT-001). Public, like the store list. */
@ApiTags('stores')
@ApiErrorResponses(400, 409)
@Controller('banners')
@Public()
export class PublicBannersController {
  constructor(private readonly banners: PublicBanners) {}

  @Get()
  @ApiOperation({
    summary:
      "Banners running now (server's clock) in the one market serving a point, in order; one whose store or store type is not available at the point is left out. 409 MARKET_AMBIGUOUS as GET /stores",
  })
  @ApiEnvelopedResponse(PublicBannerDto, { isArray: true })
  near(@Query() query: StorePointQueryDto) {
    return this.banners.near({ lat: query.lat, lng: query.lng }, query.marketId);
  }
}
