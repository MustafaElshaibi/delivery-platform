import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { PublicStores } from '../application/public-stores.js';
import { OpenNowDto, StoreCurrencyDto, StoreHoursDto, StoreLocationDto } from './merchant.dto.js';

export class StoresNearQueryDto {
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
  @ApiPropertyOptional({ enum: ['RESTAURANT', 'GROCERY'] })
  @IsOptional()
  @IsIn(['RESTAURANT', 'GROCERY'])
  type?: 'RESTAURANT' | 'GROCERY';
  @ApiPropertyOptional({ description: 'Name contains (Arabic or English)' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  q?: string;
}

export class PublicStoreDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ enum: ['RESTAURANT', 'GROCERY'] }) kind!: string;
  @ApiProperty() addressText!: string;
  @ApiProperty({ type: StoreLocationDto }) location!: StoreLocationDto;
  @ApiProperty() timezone!: string;
  @ApiProperty({ type: StoreCurrencyDto }) currency!: StoreCurrencyDto;
  @ApiProperty() prepTimeMinutes!: number;
  @ApiProperty({ type: String, nullable: true, description: 'Minor units; null = none' })
  minimumOrderMinor!: string | null;
  @ApiProperty({ type: [StoreHoursDto] }) hours!: StoreHoursDto[];
  @ApiProperty({ type: OpenNowDto }) openNow!: OpenNowDto;
}

/** Customer browse (T-CATALOG-004). Public: no session needed; general rate limits apply. */
@ApiTags('stores')
@ApiErrorResponses(400, 404)
@Controller('stores')
@Public()
export class PublicStoresController {
  constructor(private readonly stores: PublicStores) {}

  @Get()
  @ApiOperation({
    summary: 'Open-for-business branches serving a point (its service area city), with open-now',
  })
  @ApiEnvelopedResponse(PublicStoreDto, { isArray: true })
  near(@Query() query: StoresNearQueryDto) {
    return this.stores.near({ lat: query.lat, lng: query.lng }, { kind: query.type, q: query.q });
  }

  @Get(':storeId')
  @ApiOperation({ summary: 'A visible branch (404 when paused, closed, suspended or unknown)' })
  @ApiEnvelopedResponse(PublicStoreDto)
  get(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.stores.get(storeId);
  }
}
