import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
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
import { CappedPageQuery } from '../../../platform/http/paging.js';

const MINOR = /^[0-9]{1,16}$/;

export class CategoryInputDto {
  @ApiProperty({ example: 'Sandwiches' }) @IsString() @Length(1, 100) name!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nameAr?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) sortOrder?: number;
}

export class CategoryUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) name?: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nameAr?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class VariantInputDto {
  @ApiProperty({ example: 'Large' }) @IsString() @Length(1, 100) name!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nameAr?: string | null;
  @ApiProperty({ example: '150000', description: 'Minor units' })
  @Matches(MINOR)
  priceMinor!: string;
}

export class OptionInputDto {
  @ApiProperty({ example: 'Extra cheese' }) @IsString() @Length(1, 100) name!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nameAr?: string | null;
  @ApiPropertyOptional({ example: '20000', description: 'Minor units (default 0)' })
  @IsOptional()
  @Matches(MINOR)
  priceMinor?: string;
}

export class OptionGroupInputDto {
  @ApiProperty({ example: 'Extras' }) @IsString() @Length(1, 100) name!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nameAr?: string | null;
  @ApiProperty({ example: 0 }) @IsInt() @Min(0) @Max(50) minSelect!: number;
  @ApiProperty({ example: 2 }) @IsInt() @Min(1) @Max(50) maxSelect!: number;
  @ApiProperty({ type: [OptionInputDto] })
  @ValidateNested({ each: true })
  @Type(() => OptionInputDto)
  @ArrayMaxSize(50)
  options!: OptionInputDto[];
}

export class CreateProductDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() categoryId!: string;
  @ApiProperty({ example: 'Shawarma wrap' }) @IsString() @Length(1, 150) name!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 150)
  nameAr?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;
  @ApiProperty({ example: '120000', description: 'Minor units; used when there are no variants' })
  @Matches(MINOR)
  priceMinor!: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @ApiPropertyOptional({
    description: 'Needs a prescription: listed but never ordered (D-069). Default false',
  })
  @IsOptional()
  @IsBoolean()
  requiresPrescription?: boolean;
  @ApiPropertyOptional({ type: [VariantInputDto] })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  @ArrayMaxSize(30)
  variants?: VariantInputDto[];
  @ApiPropertyOptional({ type: [OptionGroupInputDto] })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => OptionGroupInputDto)
  @ArrayMaxSize(20)
  optionGroups?: OptionGroupInputDto[];
}

export class UpdateProductDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 150) name?: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 150)
  nameAr?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;
  @ApiPropertyOptional({ example: '125000' }) @IsOptional() @Matches(MINOR) priceMinor?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'A finished PRODUCT_IMAGE upload by the same member (T-CATALOG-003); null removes the picture',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  imageFileId?: string | null;
  @ApiPropertyOptional({
    description:
      'Needs a prescription (D-069). A merchant may turn it on; false on a marked product is refused (403 PRESCRIPTION_CLEAR_STAFF_ONLY)',
  })
  @IsOptional()
  @IsBoolean()
  requiresPrescription?: boolean;
}

export class ProductPictureRemovalDto {
  @ApiProperty({ format: 'uuid', description: 'The picture you looked at' })
  @IsUUID()
  fileId!: string;
  @ApiProperty() @IsString() @Length(3, 300) reason!: string;
}

export class PrescriptionReasonDto {
  @ApiProperty({
    example: 'Checked against the licence list',
    description: 'Kept in the audit log',
  })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class AdminProductsQueryDto extends CappedPageQuery {
  @ApiPropertyOptional({ description: 'Part of the name, English or Arabic' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  q?: string;

  @ApiPropertyOptional({ enum: ['true', 'false'], description: 'Only marked, or only unmarked' })
  @IsOptional()
  @IsIn(['true', 'false'])
  requiresPrescription?: 'true' | 'false';
}

export class AdminProductDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty() categoryName!: string;
  @ApiProperty({ type: String, nullable: true }) categoryNameAr!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() requiresPrescription!: boolean;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) imageFileId!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Public URL of the picture' })
  imageUrl!: string | null;
}

export class ProductAvailabilityDto {
  @ApiProperty() @IsBoolean() available!: boolean;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() variantId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() optionId?: string;
}

export class StockAdjustDto {
  @ApiProperty({ example: 25, description: 'New on-hand count (never below reserved)' })
  @IsInt()
  @Min(0)
  @Max(1000000)
  onHand!: number;
  @ApiProperty({ example: 'Weekly count' }) @IsString() @Length(3, 300) reason!: string;
}

// ── Responses ───────────────────────────────────────────────────────────────

export class VariantDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty() priceMinor!: string;
  @ApiProperty() isAvailable!: boolean;
  @ApiProperty() isActive!: boolean;
}

export class OptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty() priceMinor!: string;
  @ApiProperty() isAvailable!: boolean;
}

export class OptionGroupDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty() minSelect!: number;
  @ApiProperty() maxSelect!: number;
  @ApiProperty({ type: [OptionDto] }) options!: OptionDto[];
}

export class ProductDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) categoryId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty() priceMinor!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() isAvailable!: boolean;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ type: String, nullable: true, description: 'Public URL of the picture' })
  imageUrl!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) imageFileId!: string | null;
  @ApiProperty() requiresPrescription!: boolean;
  @ApiProperty({ type: [VariantDto] }) variants!: VariantDto[];
  @ApiProperty({ type: [OptionGroupDto] }) optionGroups!: OptionGroupDto[];
}

export class CategoryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ type: [ProductDto] }) products!: ProductDto[];
}

export class StockDto {
  @ApiProperty({ format: 'uuid' }) itemId!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) variantId!: string | null;
  @ApiProperty() onHand!: number;
  @ApiProperty() reserved!: number;
  @ApiProperty() available!: number;
}

export class CatalogOkDto {
  @ApiProperty({ example: 'ok' }) status!: string;
}
