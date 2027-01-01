import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { PublicStores, STORE_PAGE_MAX } from '../application/public-stores.js';
import {
  ArrivalRangeDto,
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
  @ApiPropertyOptional({ description: 'true: only branches that take orders now' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  openNow?: boolean;
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 5,
    description: 'Only branches with a public rating of at least this; unrated ones are left out',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(1)
  @Max(5)
  minRating?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: STORE_PAGE_MAX })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(STORE_PAGE_MAX)
  limit?: number;
  @ApiPropertyOptional({ description: '`meta.nextCursor` of the previous page, same filters' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  cursor?: string;
}

export class StorePageQueryDto {
  @ApiPropertyOptional({ example: 12.7797, description: 'With lng: adds `arrival` for this point' })
  @ValidateIf((q: StorePageQueryDto) => q.lat !== undefined || q.lng !== undefined)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat?: number;
  @ApiPropertyOptional({ example: 45.0367 })
  @ValidateIf((q: StorePageQueryDto) => q.lat !== undefined || q.lng !== undefined)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng?: number;
}

export class PublicStoreBranchTypeDto extends StoreTypeSummaryDto {
  @ApiProperty({ description: 'Checkout must send missingItemsPolicy (D-015)' })
  asksMissingItems!: boolean;
}

export class NextOpeningDto {
  @ApiProperty({ description: "0 = later today, 1 = tomorrow (the branch's calendar), up to 6" })
  inDays!: number;
  @ApiProperty({ description: '0 = Sunday … 6 = Saturday' })
  dayOfWeek!: number;
  @ApiProperty({ example: '09:00', description: "The branch's local time" })
  time!: string;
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
  @ApiProperty({ type: String, nullable: true, description: 'Square picture; null = none' })
  logoUrl!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Wide picture; null = none' })
  coverUrl!: string | null;
  @ApiProperty({
    type: StoreRatingDto,
    nullable: true,
    description: 'Null until the branch has enough reviews, or where reviews are off',
  })
  rating!: StoreRatingDto | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Minor units, by the rules a quote for the same point applies now; null = no rule. Only on lists for a delivery point. The quote decides',
  })
  deliveryFeeMinor?: string | null;
  @ApiPropertyOptional({
    type: ArrivalRangeDto,
    nullable: true,
    description:
      "About when an order arrives at the asked point (D-175), from the branch's preparation time and a straight line; null where staff switched it off. Absent without a point. The order keeps the range of its quote",
  })
  arrival?: ArrivalRangeDto | null;
  @ApiPropertyOptional({
    type: NextOpeningDto,
    nullable: true,
    description:
      'Only on a filtered or paged list: when a closed branch opens next; null while open or not within a week',
  })
  opensNext?: NextOpeningDto | null;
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
      'Branches of the one market serving a point (DC-003), with open-now; 409 MARKET_AMBIGUOUS where markets overlap and no marketId is given. With openNow, minRating, limit or cursor the list is filtered and paged: open first, then nearest (to the rounded point where the address is hidden), then id, with meta.nextCursor (400 INVALID_CURSOR). Without them: every branch by name (at most 100)',
  })
  @ApiEnvelopedResponse(PublicStoreDto, { isArray: true, paged: 'opaque' })
  near(@Query() query: StoresNearQueryDto) {
    const point = { lat: query.lat, lng: query.lng };
    const filter = { kind: query.type, q: query.q, marketId: query.marketId };
    const { openNow, minRating, limit, cursor } = query;
    return [openNow, minRating, limit, cursor].every((v) => v === undefined)
      ? this.stores.near(point, filter)
      : this.stores.page(point, { ...filter, openNow, minRating, limit, cursor });
  }

  @Get(':storeId')
  @ApiOperation({ summary: 'A visible branch (404 when paused, closed, suspended or unknown)' })
  @ApiEnvelopedResponse(PublicStoreDto)
  get(
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() { lat, lng }: StorePageQueryDto,
  ) {
    const point = lat === undefined || lng === undefined ? undefined : { lat, lng };
    return this.stores.detail(storeId, point);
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
