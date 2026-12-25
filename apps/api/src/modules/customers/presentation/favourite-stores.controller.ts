import { Controller, Delete, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { PublicStoreDto, StorePointQueryDto } from '../../merchants/merchants.public.js';
import { FavouriteStores } from '../application/favourite-stores.service.js';

class FavouriteStoreIdsDto {
  @ApiProperty({ type: [String], format: 'uuid', description: 'Newest first' })
  storeIds!: string[];
}

class FavouriteChangedDto {
  @ApiProperty({ enum: ['ok'] }) status!: 'ok';
}

/** The signed-in customer's own favourite stores (T-MOBILE-011). */
@ApiTags('me')
@ApiErrorResponses(400, 401, 403)
@RequirePermissions(Permission.ORDERS_OWN)
@Controller('me/favourite-stores')
export class FavouriteStoresController {
  constructor(private readonly favourites: FavouriteStores) {}

  @Get()
  @ApiOperation({
    summary:
      'My favourite stores that GET /stores would show at this point: open first, then nearest (409 MARKET_AMBIGUOUS as there)',
  })
  @ApiEnvelopedResponse(PublicStoreDto, { isArray: true })
  @ApiErrorResponses(409)
  list(@CurrentPrincipal() p: Principal, @Query() query: StorePointQueryDto) {
    return this.favourites.list(p.userId, { lat: query.lat, lng: query.lng }, query.marketId);
  }

  @Get('ids')
  @ApiOperation({ summary: 'The ids of all my favourite stores, wherever I am' })
  @ApiEnvelopedResponse(FavouriteStoreIdsDto)
  async ids(@CurrentPrincipal() p: Principal) {
    return { storeIds: await this.favourites.ids(p.userId) };
  }

  @Put(':storeId')
  @ApiOperation({
    summary:
      'Add a store (repeating does nothing; 404 STORE_NOT_FOUND for a hidden one, 422 FAVOURITES_FULL)',
  })
  @ApiEnvelopedResponse(FavouriteChangedDto)
  @ApiErrorResponses(404, 422)
  async add(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.favourites.add(p.userId, storeId);
    return { status: 'ok' as const };
  }

  @Delete(':storeId')
  @ApiOperation({ summary: 'Remove a store (also when it is not there)' })
  @ApiEnvelopedResponse(FavouriteChangedDto)
  async remove(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.favourites.remove(p.userId, storeId);
    return { status: 'ok' as const };
  }
}
