import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { PublicStores } from '../application/public-stores.js';
import {
  OpenNowDto,
  StoreCurrencyDto,
  StoreHoursDto,
  StoreLocationDto,
  StoreRatingDto,
} from './merchant.dto.js';
import { PublicStoreTypeDto, StoreTypeSummaryDto } from './store-type.dto.js';

export class StorePointQueryDto {
  @ApiProperty({ example: 12.7797 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;
  @ApiProperty({ example: 45.0367 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Required where markets overlap (409 MARKET_AMBIGUOUS lists them; see GET /coverage)',
  })
  @IsOptional()
  @IsUUID()
  marketId?: string;
}

export class StoresNearQueryDto extends StorePointQueryDto {
  @ApiPropertyOptional({ description: 'Store type code; an unknown one gives an empty list' })
  @IsOptional()
  @IsString()
  @Length(1, 32)
  type?: string;
  @ApiPropertyOptional({ description: 'Name contains (Arabic or English)' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  q?: string;
}

export class PublicStoreBranchTypeDto extends StoreTypeSummaryDto {
  @ApiProperty({ description: 'Checkout must send missingItemsPolicy (D-015)' })
  asksMissingItems!: boolean;
}

export class PublicStoreDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ description: 'Store type code' }) kind!: string;
  @ApiProperty({ type: PublicStoreBranchTypeDto }) type!: PublicStoreBranchTypeDto;
  @ApiProperty({ description: 'Empty when the store type hides the address' })
  addressText!: string;
  @ApiProperty({
    type: StoreLocationDto,
    description: 'Rounded to 2 decimals when the store type hides the address',
  })
  location!: StoreLocationDto;
  @ApiProperty() timezone!: string;
  @ApiProperty({ type: StoreCurrencyDto }) currency!: StoreCurrencyDto;
  @ApiProperty() prepTimeMinutes!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Minor units; null = none. The effective minimum of a quote: the branch's, or the platform's where higher. The single-branch read has no delivery point, so no delivery zone's floor",
  })
  minimumOrderMinor!: string | null;
  @ApiProperty({ type: [StoreHoursDto] }) hours!: StoreHoursDto[];
  @ApiProperty({ type: OpenNowDto }) openNow!: OpenNowDto;
  @ApiProperty({ type: String, nullable: true, description: 'Square; null while there is none' })
  logoUrl!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Wide; null while there is none' })
  coverUrl!: string | null;
  @ApiProperty({
    type: StoreRatingDto,
    nullable: true,
    description: 'Null until the branch has enough reviews, or where reviews are off',
  })
  rating!: StoreRatingDto | null;
}

/** Customer browse (T-CATALOG-004). Public: no session needed; general rate limits apply. */
@ApiTags('stores')
@ApiErrorResponses(400, 404, 409)
@Controller('stores')
@Public()
export class PublicStoresController {
  constructor(private readonly stores: PublicStores) {}

  @Get()
  @ApiOperation({
    summary:
      'Branches of the one market serving a point (DC-003), with open-now; 409 MARKET_AMBIGUOUS where markets overlap and no marketId is given',
  })
  @ApiEnvelopedResponse(PublicStoreDto, { isArray: true })
  near(@Query() query: StoresNearQueryDto) {
    return this.stores.near(
      { lat: query.lat, lng: query.lng },
      { kind: query.type, q: query.q, marketId: query.marketId },
    );
  }

  @Get(':storeId')
  @ApiOperation({ summary: 'A visible branch (404 when paused, closed, suspended or unknown)' })
  @ApiEnvelopedResponse(PublicStoreDto)
  get(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.stores.detail(storeId);
  }
}

/** The store types a customer can choose at a point (D-068). */
@ApiTags('stores')
@ApiErrorResponses(400, 409)
@Controller('store-types')
@Public()
export class PublicStoreTypesController {
  constructor(private readonly stores: PublicStores) {}

  @Get()
  @ApiOperation({
    summary:
      'Store types with at least one visible branch at the point, in the one market serving it; 409 MARKET_AMBIGUOUS as GET /stores',
  })
  @ApiEnvelopedResponse(PublicStoreTypeDto, { isArray: true })
  near(@Query() query: StorePointQueryDto) {
    return this.stores.typesNear({ lat: query.lat, lng: query.lng }, query.marketId);
  }
}
