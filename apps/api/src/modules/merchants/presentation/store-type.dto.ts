import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  MERCHANT_DOCUMENT_TYPES,
  type MerchantDocumentTypeValue,
  STORE_TYPE_CODE,
  STORE_TYPE_ICONS,
  type StoreTypeIcon,
} from '../domain/store-types.js';

const STATUSES = ['ACTIVE', 'INACTIVE'] as const;
const MODES = ['AVAILABILITY_ONLY', 'TRACKED'] as const;

const Present = () => ValidateIf((_, v) => v !== undefined);

export class StoreTypeSummaryDto {
  @ApiProperty({ example: 'RESTAURANT' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty({ enum: STORE_TYPE_ICONS }) icon!: string;
}

export class PublicStoreTypeDto extends StoreTypeSummaryDto {
  @ApiProperty({ description: 'Visible branches of this type at the point' }) branchCount!: number;
}

export class CreateStoreTypeDto {
  @ApiProperty({ example: 'FLOWERS', description: 'Never changes after creation' })
  @IsString()
  @Matches(STORE_TYPE_CODE)
  code!: string;
  @ApiProperty() @IsString() @Length(1, 80) name!: string;
  @ApiProperty() @IsString() @Length(1, 80) nameAr!: string;
  @ApiProperty({ enum: STORE_TYPE_ICONS }) @IsIn(STORE_TYPE_ICONS) icon!: StoreTypeIcon;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: (typeof STATUSES)[number];
  @ApiProperty({ enum: MODES, description: 'Used when a branch is created without a mode' })
  @IsIn(MODES)
  defaultInventoryMode!: (typeof MODES)[number];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() asksMissingItems?: boolean;
  @ApiPropertyOptional({ description: 'The shorter time limit for item claims (D-074i)' })
  @IsOptional()
  @IsBoolean()
  sellsFood?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() hidesAddress?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() regulated?: boolean;
  @ApiPropertyOptional({ enum: MERCHANT_DOCUMENT_TYPES, isArray: true })
  @IsOptional()
  @ArrayMaxSize(10)
  @IsIn(MERCHANT_DOCUMENT_TYPES, { each: true })
  requiredDocuments?: MerchantDocumentTypeValue[];
}

/** Absent fields keep their value; `null` is refused (`ValidateIf` on undefined only). */
export class UpdateStoreTypeDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
  @ApiPropertyOptional() @Present() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional() @Present() @IsString() @Length(1, 80) nameAr?: string;
  @ApiPropertyOptional({ enum: STORE_TYPE_ICONS })
  @Present()
  @IsIn(STORE_TYPE_ICONS)
  icon?: StoreTypeIcon;
  @ApiPropertyOptional() @Present() @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @ApiPropertyOptional({ enum: STATUSES })
  @Present()
  @IsIn(STATUSES)
  status?: (typeof STATUSES)[number];
  @ApiPropertyOptional({ enum: MODES })
  @Present()
  @IsIn(MODES)
  defaultInventoryMode?: (typeof MODES)[number];
  @ApiPropertyOptional() @Present() @IsBoolean() asksMissingItems?: boolean;
  @ApiPropertyOptional() @Present() @IsBoolean() sellsFood?: boolean;
  @ApiPropertyOptional() @Present() @IsBoolean() hidesAddress?: boolean;
  @ApiPropertyOptional() @Present() @IsBoolean() regulated?: boolean;
  @ApiPropertyOptional({ enum: MERCHANT_DOCUMENT_TYPES, isArray: true })
  @Present()
  @ArrayMaxSize(10)
  @IsIn(MERCHANT_DOCUMENT_TYPES, { each: true })
  requiredDocuments?: MerchantDocumentTypeValue[];
  @ApiPropertyOptional({
    description:
      'Required to deactivate a type that has branches, and to loosen a regulated type (which also needs markets.activate and step-up)',
  })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  reason?: string;
}

export class SetStoreTypeMarketDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
  @ApiPropertyOptional({
    description: 'Required to enable a regulated type (the approval reference)',
  })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  reason?: string;
}

export class SetStoreTypeLaterOrdersDto {
  @ApiProperty() @IsBoolean() allowed!: boolean;
  @ApiPropertyOptional({
    description: 'Required to allow it for a regulated type (the approval reference)',
  })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  reason?: string;
}

export class StoreTypeMarketDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ description: 'Stores of this kind may offer orders for a later time (D-102)' })
  laterOrdersAllowed!: boolean;
  @ApiProperty() branchCount!: number;
}

export class StoreTypeDto extends StoreTypeSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ enum: MODES }) defaultInventoryMode!: string;
  @ApiProperty() asksMissingItems!: boolean;
  @ApiProperty() sellsFood!: boolean;
  @ApiProperty() hidesAddress!: boolean;
  @ApiProperty() regulated!: boolean;
  @ApiProperty({ enum: MERCHANT_DOCUMENT_TYPES, isArray: true }) requiredDocuments!: string[];
  @ApiProperty() version!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
  @ApiProperty({ description: 'Branches of this type, whatever their status' })
  branchCount!: number;
  @ApiProperty({ type: [StoreTypeMarketDto], description: 'Every market' })
  markets!: StoreTypeMarketDto[];
}
