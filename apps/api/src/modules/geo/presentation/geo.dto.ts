import { ApiProperty, ApiPropertyOptional, type ApiPropertyOptions } from '@nestjs/swagger';
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  ArrayNotEmpty,
  ArrayUnique,
} from 'class-validator';
import { APP_LANGUAGES, type AppLanguage } from '../domain/market-languages.js';
import { GEO_STATUSES, type GeoStatusValue } from '../application/geo-admin.service.js';

const BOUNDARY_SCHEMA = {
  type: 'object',
  description:
    'GeoJSON Polygon or MultiPolygon geometry (RFC 7946). Positions are [lng, lat]; rings must be closed. Stored as a MultiPolygon.',
  example: {
    type: 'Polygon',
    coordinates: [
      [
        [44.18, 15.35],
        [44.22, 15.35],
        [44.22, 15.39],
        [44.18, 15.39],
        [44.18, 15.35],
      ],
    ],
  },
  additionalProperties: true,
} satisfies ApiPropertyOptions;

export class CreateCityDto {
  @ApiProperty({ example: 'sanaa', description: 'Stable slug: lowercase letters, digits, "-"' })
  @IsString()
  @Length(2, 50)
  code!: string;

  @ApiProperty({ example: 'صنعاء', maxLength: 100 })
  @IsString()
  @Length(1, 100)
  nameAr!: string;

  @ApiProperty({ example: "Sana'a", maxLength: 100 })
  @IsString()
  @Length(1, 100)
  nameEn!: string;

  @ApiProperty({ example: 'Asia/Aden', description: 'IANA time zone' })
  @IsString()
  @Length(1, 64)
  timezone!: string;

  @ApiProperty({ format: 'uuid', description: 'Settlement market (D-004); fixed once created' })
  @IsUUID()
  marketId!: string;

  @ApiProperty({ format: 'uuid', description: 'Region in the market’s country (D-004 hierarchy)' })
  @IsUUID()
  regionId!: string;

  @ApiPropertyOptional({ enum: GEO_STATUSES, default: 'INACTIVE' })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;
}

export class UpdateCityDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nameAr?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nameEn?: string;

  @ApiPropertyOptional({ example: 'Asia/Aden' })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  timezone?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Set once for cities created before regions; required by any edit of such a city',
  })
  @IsOptional()
  @IsUUID()
  regionId?: string;

  @ApiPropertyOptional({ enum: GEO_STATUSES })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;
}

export class CityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() timezone!: string;
  @ApiProperty({ enum: GEO_STATUSES }) status!: GeoStatusValue;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) marketId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) regionId!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class CreateMarketDto {
  @ApiProperty({ example: 'aden-yer', description: 'Stable slug' })
  @IsString()
  @Length(2, 50)
  code!: string;

  @ApiProperty({ example: 'Aden (YER)' })
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiProperty({ example: 'YER', description: 'ISO 4217 code' })
  @Matches(/^[A-Za-z]{3}$/)
  currencyCode!: string;

  @ApiProperty({ example: 'YE', description: 'ISO 3166-1 country of the settlement regime' })
  @Matches(/^[A-Za-z]{2}$/)
  countryCode!: string;

  @ApiProperty({ example: '100', description: 'Cash rounding increment in minor units (D-003a)' })
  @Matches(/^[0-9]{1,7}$/)
  cashRoundingMinor!: string;

  @ApiPropertyOptional({ enum: GEO_STATUSES, default: 'INACTIVE' })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;
}

export class UpdateMarketDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional({ example: '100' })
  @IsOptional()
  @Matches(/^[0-9]{1,7}$/)
  cashRoundingMinor?: string;

  @ApiPropertyOptional({
    example: 'YE',
    description:
      'Set once for markets created before countries; required by any edit of such a market',
  })
  @IsOptional()
  @Matches(/^[A-Za-z]{2}$/)
  countryCode?: string;

  @ApiPropertyOptional({ enum: APP_LANGUAGES, isArray: true, description: 'Offered to customers' })
  @IsOptional()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(APP_LANGUAGES, { each: true })
  languages?: AppLanguage[];

  @ApiPropertyOptional({ enum: APP_LANGUAGES, description: 'One of the offered languages' })
  @IsOptional()
  @IsIn(APP_LANGUAGES)
  defaultLanguage?: AppLanguage;

  @ApiPropertyOptional({
    enum: GEO_STATUSES,
    description: 'Activation and deactivation need `markets.activate` (SUPER_ADMIN) and a reason',
  })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;

  @ApiPropertyOptional({
    description: 'Required (3–500) when `status` changes: recorded in the audit log',
  })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  reason?: string;
}

export class MarketDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() currencyCode!: string;
  @ApiProperty() currencyExponent!: number;
  @ApiProperty({ type: String, nullable: true, example: 'YE' }) countryCode!: string | null;
  @ApiProperty({ description: 'Minor units, decimal string' }) cashRoundingMinor!: string;
  @ApiProperty({ enum: APP_LANGUAGES, isArray: true }) languages!: string[];
  @ApiProperty({ enum: APP_LANGUAGES }) defaultLanguage!: string;
  @ApiProperty({ enum: GEO_STATUSES }) status!: GeoStatusValue;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class CreateServiceAreaDto {
  @ApiProperty({ example: 'Hadda', maxLength: 100 })
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiProperty(BOUNDARY_SCHEMA)
  @IsObject()
  boundary!: Record<string, unknown>;

  @ApiPropertyOptional({ enum: GEO_STATUSES, default: 'INACTIVE' })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;
}

export class UpdateServiceAreaDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional(BOUNDARY_SCHEMA)
  @IsOptional()
  @IsObject()
  boundary?: Record<string, unknown>;

  @ApiPropertyOptional({ enum: GEO_STATUSES })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;
}

export class AreaOverlapDto {
  @ApiProperty({ format: 'uuid' }) areaId!: string;
  @ApiProperty() areaName!: string;
  @ApiProperty() cityCode!: string;
  @ApiProperty() marketCode!: string;
}

export class ServiceAreaDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: GEO_STATUSES }) status!: GeoStatusValue;
  @ApiProperty({
    type: 'object',
    description: 'GeoJSON MultiPolygon, positions [lng, lat]',
    additionalProperties: true,
  })
  boundary!: Record<string, unknown>;
  @ApiProperty({ description: 'Geodesic area in km²' }) areaKm2!: number;
  @ApiProperty({
    type: AreaOverlapDto,
    isArray: true,
    description: 'Active areas of other markets overlapping this one (DC-003)',
  })
  crossMarketOverlaps!: AreaOverlapDto[];
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class CountryDto {
  @ApiProperty({ example: 'YE' }) code!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty({ example: '967', description: 'International dialling code (stored data)' })
  dialCode!: string;
  @ApiProperty({ example: 'ar' }) defaultLanguage!: string;
  @ApiProperty({ enum: GEO_STATUSES }) status!: GeoStatusValue;
  @ApiProperty() regionCount!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class CountryChoiceDto {
  @ApiProperty({ example: 'EG' }) code!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty({ example: '20' }) dialCode!: string;
  @ApiProperty({ type: String, isArray: true, example: ['Africa/Cairo'] }) timeZones!: string[];
}

export class CurrencyChoiceDto {
  @ApiProperty({ example: 'EGP' }) code!: string;
  @ApiProperty({ example: 2, description: 'Minor-unit digits (ISO 4217)' }) exponent!: number;
  @ApiProperty() name!: string;
}

export class GeoChoicesDto {
  @ApiProperty({ type: CountryChoiceDto, isArray: true }) countries!: CountryChoiceDto[];
  @ApiProperty({ type: CurrencyChoiceDto, isArray: true }) currencies!: CurrencyChoiceDto[];
}

export class CreateCountryDto {
  @ApiProperty({ example: 'YE', description: 'ISO 3166-1 alpha-2' })
  @Matches(/^[A-Za-z]{2}$/)
  code!: string;
  @ApiProperty() @IsString() @Length(1, 100) nameEn!: string;
  @ApiProperty() @IsString() @Length(1, 100) nameAr!: string;
  @ApiProperty({ example: '967' }) @Matches(/^\+?[1-9][0-9]{0,3}$/) dialCode!: string;
  @ApiProperty({ example: 'ar', description: 'ISO 639-1' })
  @Matches(/^[A-Za-z]{2}$/)
  defaultLanguage!: string;
}

export class UpdateCountryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) nameEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) nameAr?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^\+?[1-9][0-9]{0,3}$/) dialCode?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[A-Za-z]{2}$/) defaultLanguage?: string;
  @ApiPropertyOptional({
    enum: GEO_STATUSES,
    description: 'Activation and deactivation need `markets.activate` (SUPER_ADMIN) and a reason',
  })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;

  @ApiPropertyOptional({
    description: 'Required (3–500) when `status` changes: recorded in the audit log',
  })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  reason?: string;
}

export class RegionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() countryCode!: string;
  @ApiProperty({ example: 'aden' }) code!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty({ enum: GEO_STATUSES }) status!: GeoStatusValue;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class CreateRegionDto {
  @ApiProperty({ example: 'aden', description: 'Slug unique within the country' })
  @IsString()
  @Length(2, 50)
  code!: string;
  @ApiProperty({ example: 'Aden' }) @IsString() @Length(1, 100) nameEn!: string;
  @ApiProperty({ example: 'عدن' }) @IsString() @Length(1, 100) nameAr!: string;
  @ApiPropertyOptional({ enum: GEO_STATUSES, default: 'INACTIVE' })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;
}

export class UpdateRegionDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) nameEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) nameAr?: string;
  @ApiPropertyOptional({ enum: GEO_STATUSES })
  @IsOptional()
  @IsIn(GEO_STATUSES)
  status?: GeoStatusValue;
}

export class ReadinessItemDto {
  @ApiProperty({ example: 'cashLimit' }) key!: string;
  @ApiProperty() ok!: boolean;
  @ApiProperty() message!: string;
}

export class MarketReadinessDto {
  @ApiProperty() ready!: boolean;
  @ApiProperty({ type: ReadinessItemDto, isArray: true }) items!: ReadinessItemDto[];
}
