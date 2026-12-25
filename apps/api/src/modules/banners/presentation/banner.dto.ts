import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ALT_TEXT_MAX, POSITION_MAX } from '../domain/banner-rules.js';

const LINK_TYPES = ['STORE', 'STORE_TYPE'] as const;
const STATES = ['OFF', 'SCHEDULED', 'ACTIVE', 'ENDED'] as const;
/** An instant with its offset, so the meaning never depends on the server's time zone. */
const INSTANT = /(Z|[+-]\d{2}:\d{2})$/;

export class BannerLinkDto {
  @ApiProperty({ enum: LINK_TYPES })
  @IsIn(LINK_TYPES)
  type!: (typeof LINK_TYPES)[number];
  @ApiPropertyOptional({ format: 'uuid', description: 'Required when type is STORE' })
  @ValidateIf((o: BannerLinkDto) => o.type === 'STORE')
  @IsDefined()
  @IsUUID()
  storeId?: string;
  @ApiPropertyOptional({ description: 'Required when type is STORE_TYPE' })
  @ValidateIf((o: BannerLinkDto) => o.type === 'STORE_TYPE')
  @IsDefined()
  @IsString()
  @Length(2, 32)
  storeTypeCode?: string;
}

export class CreateBannerDto {
  @ApiProperty({ format: 'uuid', description: 'A finished HOME_BANNER file you uploaded' })
  @IsUUID()
  imageFileId!: string;
  @ApiProperty({ maxLength: ALT_TEXT_MAX, description: 'Read by screen readers, in Arabic' })
  @IsString()
  @Length(1, ALT_TEXT_MAX)
  altAr!: string;
  @ApiProperty({ maxLength: ALT_TEXT_MAX, description: 'Read by screen readers, in English' })
  @IsString()
  @Length(1, ALT_TEXT_MAX)
  altEn!: string;
  @ApiPropertyOptional({ type: BannerLinkDto, nullable: true, description: 'null: no link' })
  @IsOptional()
  @ValidateNested()
  @Type(() => BannerLinkDto)
  link?: BannerLinkDto | null;
  @ApiProperty({ format: 'date-time', description: 'With an offset or Z' })
  @IsISO8601({ strict: true })
  @Matches(INSTANT, { message: 'startsAt needs an offset or Z' })
  startsAt!: string;
  @ApiProperty({ format: 'date-time', description: 'Shown until this moment, not including it' })
  @IsISO8601({ strict: true })
  @Matches(INSTANT, { message: 'endsAt needs an offset or Z' })
  endsAt!: string;
  @ApiProperty({ minimum: 0, maximum: POSITION_MAX, description: 'Smaller shows first' })
  @IsInt()
  @Min(0)
  @Max(POSITION_MAX)
  position!: number;
  @ApiProperty({ description: 'false: kept but not shown' })
  @IsBoolean()
  enabled!: boolean;
}

/** Fields left out are kept. `link: null` removes the link; no other field accepts null. */
export class UpdateBannerDto {
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  expectedVersion!: number;
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((o: UpdateBannerDto) => o.imageFileId !== undefined)
  @IsUUID()
  imageFileId?: string;
  @ApiPropertyOptional({ maxLength: ALT_TEXT_MAX })
  @ValidateIf((o: UpdateBannerDto) => o.altAr !== undefined)
  @IsString()
  @Length(1, ALT_TEXT_MAX)
  altAr?: string;
  @ApiPropertyOptional({ maxLength: ALT_TEXT_MAX })
  @ValidateIf((o: UpdateBannerDto) => o.altEn !== undefined)
  @IsString()
  @Length(1, ALT_TEXT_MAX)
  altEn?: string;
  @ApiPropertyOptional({ type: BannerLinkDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => BannerLinkDto)
  link?: BannerLinkDto | null;
  @ApiPropertyOptional({ format: 'date-time' })
  @ValidateIf((o: UpdateBannerDto) => o.startsAt !== undefined)
  @IsISO8601({ strict: true })
  @Matches(INSTANT, { message: 'startsAt needs an offset or Z' })
  startsAt?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @ValidateIf((o: UpdateBannerDto) => o.endsAt !== undefined)
  @IsISO8601({ strict: true })
  @Matches(INSTANT, { message: 'endsAt needs an offset or Z' })
  endsAt?: string;
  @ApiPropertyOptional({ minimum: 0, maximum: POSITION_MAX })
  @ValidateIf((o: UpdateBannerDto) => o.position !== undefined)
  @IsInt()
  @Min(0)
  @Max(POSITION_MAX)
  position?: number;
  @ApiPropertyOptional()
  @ValidateIf((o: UpdateBannerDto) => o.enabled !== undefined)
  @IsBoolean()
  enabled?: boolean;
}

export class RemoveBannerDto {
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  expectedVersion!: number;
}

export class BannerTargetsQueryDto {
  @ApiPropertyOptional({ description: 'Store name contains (Arabic or English)' })
  @IsOptional()
  @IsString()
  @Length(0, 80)
  q?: string;
}

export class BannerLinkViewDto {
  @ApiProperty({ enum: LINK_TYPES }) type!: (typeof LINK_TYPES)[number];
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) storeId!: string | null;
  @ApiProperty({ type: String, nullable: true }) storeTypeCode!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ description: 'false: paused, closed or switched off, so nobody sees the banner' })
  available!: boolean;
}

export class BannerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ format: 'uuid' }) imageFileId!: string;
  @ApiProperty({ type: String, nullable: true }) imageUrl!: string | null;
  @ApiProperty() altAr!: string;
  @ApiProperty() altEn!: string;
  @ApiProperty({ type: BannerLinkViewDto, nullable: true }) link!: BannerLinkViewDto | null;
  @ApiProperty() startsAt!: Date;
  @ApiProperty() endsAt!: Date;
  @ApiProperty() position!: number;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ enum: STATES, description: "At the server's clock" }) state!: string;
  @ApiProperty() version!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class BannerTargetStoreDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ enum: ['ACTIVE', 'PAUSED', 'SUSPENDED'] }) status!: string;
}

export class BannerTargetTypeDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() nameAr!: string;
}

export class BannerTargetsDto {
  @ApiProperty({ type: [BannerTargetStoreDto], description: 'At most 50, by name' })
  stores!: BannerTargetStoreDto[];
  @ApiProperty({ type: [BannerTargetTypeDto] }) storeTypes!: BannerTargetTypeDto[];
}

export class PublicBannerLinkDto {
  @ApiProperty({ enum: LINK_TYPES }) type!: (typeof LINK_TYPES)[number];
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) storeId!: string | null;
  @ApiProperty({ type: String, nullable: true }) storeTypeCode!: string | null;
}

export class PublicBannerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() imageUrl!: string;
  @ApiProperty() altAr!: string;
  @ApiProperty() altEn!: string;
  @ApiProperty({ type: PublicBannerLinkDto, nullable: true }) link!: PublicBannerLinkDto | null;
}
