import { ApiProperty, ApiPropertyOptional, type ApiPropertyOptions } from '@nestjs/swagger';
import { IsIn, IsObject, IsOptional, IsString, Length } from 'class-validator';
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
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
