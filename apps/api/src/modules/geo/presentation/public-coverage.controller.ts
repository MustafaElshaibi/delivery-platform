import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, Max, Min } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { ServiceAreaQueries } from '../geo.public.js';

export class PointQueryDto {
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
}

export class ServingMarketDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() marketCode!: string;
  @ApiProperty() marketName!: string;
  @ApiProperty({ example: 'YER' }) currencyCode!: string;
  @ApiProperty({ type: String, nullable: true, example: 'YE' }) countryCode!: string | null;
  @ApiProperty({ type: String, isArray: true, example: ['ar', 'en'] }) languages!: string[];
  @ApiProperty({ example: 'ar' }) defaultLanguage!: string;
}

export class CoverageDto {
  @ApiProperty() covered!: boolean;
  @ApiProperty({
    description:
      'More than one: areas of different markets overlap here; browse needs ?marketId (DC-003)',
  })
  ambiguous!: boolean;
  @ApiProperty({ type: ServingMarketDto, isArray: true }) markets!: ServingMarketDto[];
}

/** Which settlement markets deliver to a point (DC-003). Public, like browsing. */
@ApiTags('stores')
@ApiErrorResponses(400)
@Controller('coverage')
@Public()
export class PublicCoverageController {
  constructor(private readonly areas: ServiceAreaQueries) {}

  @Get()
  @ApiOperation({ summary: 'Active markets that deliver to a point' })
  @ApiEnvelopedResponse(CoverageDto)
  async at(@Query() query: PointQueryDto): Promise<CoverageDto> {
    const markets = await this.areas.marketsAt({ lat: query.lat, lng: query.lng });
    return {
      covered: markets.length > 0,
      ambiguous: markets.length > 1,
      markets: markets.map(({ cityIds: _cityIds, ...m }) => m),
    };
  }
}
