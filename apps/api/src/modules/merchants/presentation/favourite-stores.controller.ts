import { Controller, Delete, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { FavouriteStores } from '../application/favourite-stores.js';
import { PublicStoreDto } from './public-stores.controller.js';

const oneGiven = (q: FavouritesQueryDto) => q.lat !== undefined || q.lng !== undefined;

class FavouritesQueryDto {
  @ApiPropertyOptional({ example: 12.7797, description: 'With `lng`: fills `delivers`' })
  @ValidateIf(oneGiven)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat?: number;
  @ApiPropertyOptional({ example: 45.0367 })
  @ValidateIf(oneGiven)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng?: number;
  @ApiPropertyOptional({
    format: 'uuid',
    description: "The address's market: only its branches count as delivering there",
  })
  @IsOptional()
  @IsUUID()
  marketId?: string;
}

export class FavouriteStoreDto {
  @ApiProperty({ type: PublicStoreDto, description: 'The card of the store list' })
  store!: PublicStoreDto;
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'Whether it delivers to the asked point; null when none was given',
  })
  delivers!: boolean | null;
}

class FavouriteChangedDto {
  @ApiProperty({ enum: ['ok'] }) status!: 'ok';
}

/** The signed-in customer's favourite stores (T-MOBILE-011). */
@ApiTags('stores')
@ApiErrorResponses(400, 401, 403)
@Controller('me/favourite-stores')
@RequirePermissions(Permission.ORDERS_OWN)
export class FavouriteStoresController {
  constructor(private readonly favourites: FavouriteStores) {}

  @Get()
  @ApiOperation({
    summary: 'My favourite stores, newest first; branches hidden from customers are left out',
  })
  @ApiEnvelopedResponse(FavouriteStoreDto, { isArray: true })
  list(@CurrentPrincipal() p: Principal, @Query() q: FavouritesQueryDto) {
    return this.favourites.list(
      p.userId,
      q.lat === undefined || q.lng === undefined
        ? undefined
        : { point: { lat: q.lat, lng: q.lng }, marketId: q.marketId },
    );
  }

  @Put(':storeId')
  @ApiOperation({ summary: 'Keep a visible branch as a favourite (again changes nothing)' })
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
  @ApiOperation({ summary: 'Take a branch out of my favourites (also when it is not there)' })
  @ApiEnvelopedResponse(FavouriteChangedDto)
  async remove(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.favourites.remove(p.userId, storeId);
    return { status: 'ok' as const };
  }
}
