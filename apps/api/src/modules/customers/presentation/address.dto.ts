import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmptyObject,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/** Coordinates are always `{ lat, lng }` objects in the API (docs/api-contracts.md). */
export class LocationDto {
  @ApiProperty({ example: 15.3694, minimum: -90, maximum: 90 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;

  @ApiProperty({ example: 44.191, minimum: -180, maximum: 180 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;
}

export class CreateAddressDto {
  @ApiProperty({ example: 'Home', maxLength: 40 })
  @IsString()
  @Length(1, 40)
  label!: string;

  @ApiProperty({
    example: 'Hadda Street, building next to Al-Saeed pharmacy, 3rd floor',
    description: 'Street, building, district and a nearby landmark',
    minLength: 5,
    maxLength: 500,
  })
  @IsString()
  @Length(5, 500)
  details!: string;

  @ApiPropertyOptional({ type: String, maxLength: 300, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  courierNotes?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  contactName?: string | null;

  @ApiPropertyOptional({
    type: String,
    example: '+967771234567',
    nullable: true,
    description: 'Phone to call on arrival; omitted → the account phone',
  })
  @IsOptional()
  @IsString()
  @Length(5, 32)
  contactPhone?: string | null;

  @ApiPropertyOptional({
    example: 'SA',
    description: 'Country the user selected for a national number (ISO 3166-1 alpha-2)',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  phoneCountry?: string;

  @ApiProperty({ type: LocationDto })
  @IsNotEmptyObject()
  @ValidateNested()
  @Type(() => LocationDto)
  location!: LocationDto;

  @ApiPropertyOptional({ example: 'YE', description: 'ISO 3166-1 alpha-2' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  countryCode?: string;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  region?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  district?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  street?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  building?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  floor?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  unit?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 20, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  landmark?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Service region for this pin. Required where several serve it (409 MARKET_AMBIGUOUS)',
  })
  @IsOptional()
  @IsUUID()
  marketId?: string;

  @ApiPropertyOptional({ description: 'Make this the default address (the first one always is)' })
  @IsOptional()
  @IsBoolean()
  makeDefault?: boolean;
}

/** PATCH: omitted fields are unchanged; `null` clears an optional field. */
export class UpdateAddressDto {
  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  label?: string;

  @ApiPropertyOptional({ minLength: 5, maxLength: 500 })
  @IsOptional()
  @IsString()
  @Length(5, 500)
  details?: string;

  @ApiPropertyOptional({ type: String, maxLength: 300, nullable: true })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(300)
  courierNotes?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(80)
  contactName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @Length(5, 32)
  contactPhone?: string | null;

  @ApiPropertyOptional({
    example: 'SA',
    description: 'Country the user selected for a national number (ISO 3166-1 alpha-2)',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  phoneCountry?: string;

  @ApiPropertyOptional({ type: LocationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocationDto)
  location?: LocationDto;

  @ApiPropertyOptional({ example: 'YE', description: 'ISO 3166-1 alpha-2' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  countryCode?: string;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  region?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  district?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  street?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  building?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  floor?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  unit?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 20, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  landmark?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Service region for this pin. Required where several serve it (409 MARKET_AMBIGUOUS)',
  })
  @IsOptional()
  @IsUUID()
  marketId?: string;
}

export class AddressDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() label!: string;
  @ApiProperty() details!: string;
  @ApiProperty({ type: String, nullable: true }) courierNotes!: string | null;
  @ApiProperty({ type: String, nullable: true }) contactName!: string | null;
  @ApiProperty({ type: String, nullable: true }) contactPhone!: string | null;
  @ApiProperty({ type: LocationDto }) location!: LocationDto;
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Bound service region (DC-003); null when none is bound',
  })
  marketId!: string | null;
  @ApiProperty({ type: String, nullable: true }) countryCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) region!: string | null;
  @ApiProperty({ type: String, nullable: true }) city!: string | null;
  @ApiProperty({ type: String, nullable: true }) district!: string | null;
  @ApiProperty({ type: String, nullable: true }) street!: string | null;
  @ApiProperty({ type: String, nullable: true }) building!: string | null;
  @ApiProperty({ type: String, nullable: true }) floor!: string | null;
  @ApiProperty({ type: String, nullable: true }) unit!: string | null;
  @ApiProperty({ type: String, nullable: true }) postalCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) landmark!: string | null;
  @ApiProperty() isDefault!: boolean;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
