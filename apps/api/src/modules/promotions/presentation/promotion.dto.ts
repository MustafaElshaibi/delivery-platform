import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { PublicStoreDto } from '../../merchants/merchants.public.js';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { CappedPageQuery } from '../../../platform/http/paging.js';

const AMOUNT = /^[1-9][0-9]{0,15}$/;
const TYPES = ['PERCENTAGE', 'FIXED'] as const;
const STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED'] as const;

class PromotionTermsDto {
  @ApiProperty({ description: 'Shown to the customer' })
  @IsString()
  @Length(1, 80)
  name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) nameAr?: string;

  @ApiProperty({ enum: TYPES })
  @IsIn(TYPES)
  discountType!: (typeof TYPES)[number];

  @ApiPropertyOptional({ description: 'PERCENTAGE: basis points', minimum: 1, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  rateBps?: number;

  @ApiPropertyOptional({ description: 'PERCENTAGE: ceiling in minor units' })
  @IsOptional()
  @Matches(AMOUNT)
  maxDiscountMinor?: string;

  @ApiPropertyOptional({ description: 'FIXED: minor units' })
  @IsOptional()
  @Matches(AMOUNT)
  amountMinor?: string;

  @ApiPropertyOptional({ description: 'Lowest items value, minor units' })
  @IsOptional()
  @Matches(AMOUNT)
  minItemsMinor?: string;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() firstOrderOnly?: boolean;

  @ApiProperty({ type: Date }) @Type(() => Date) @IsDate() startsAt!: Date;
  @ApiProperty({ type: Date }) @Type(() => Date) @IsDate() endsAt!: Date;
}

export class CreateOfferDto extends PromotionTermsDto {
  @ApiPropertyOptional({ type: [String], description: 'Omit for the whole store' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  productIds?: string[];

  @ApiPropertyOptional({ description: 'Minor units; omit for no budget' })
  @IsOptional()
  @Matches(AMOUNT)
  budgetMinor?: string;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(1000) perCustomerLimit?: number;
}

export class CreatePromoCodeDto extends PromotionTermsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;

  @ApiProperty({ description: '4 to 20 letters and digits; stored in upper case' })
  @Matches(/^[A-Za-z0-9]{4,20}$/)
  code!: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  storeIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Store type codes' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(/^[A-Z][A-Z0-9_]{1,31}$/, { each: true })
  storeTypes?: string[];

  @ApiProperty({ description: 'Minor units' }) @Matches(AMOUNT) budgetMinor!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1000) perCustomerLimit!: number;
}

export class OfferVersionDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number;
}

export class OfferBudgetDto extends OfferVersionDto {
  @ApiProperty({ description: 'The new, higher budget in minor units' })
  @Matches(AMOUNT)
  budgetMinor!: string;
}

export class PromoCodeActionDto extends OfferVersionDto {
  @ApiProperty({ description: '3–500 characters' }) @IsString() @Length(3, 500) reason!: string;
}

export class PromoCodeBudgetDto extends PromoCodeActionDto {
  @ApiProperty({ description: 'The new, higher budget in minor units' })
  @Matches(AMOUNT)
  budgetMinor!: string;
}

export class PromoCodesQuery extends CappedPageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: (typeof STATUSES)[number];
}

export class StoreOffersQuery extends PromoCodesQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() storeId?: string;
}

export class PromotionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) storeId!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: ['MERCHANT', 'PLATFORM'] }) fundedBy!: string;
  @ApiProperty({ type: String, nullable: true }) code!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ enum: TYPES }) discountType!: string;
  @ApiProperty({ type: Number, nullable: true }) rateBps!: number | null;
  @ApiProperty({ type: String, nullable: true }) maxDiscountMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) amountMinor!: string | null;
  @ApiProperty({ type: [String], nullable: true, description: 'Null: the whole store' })
  productIds!: string[] | null;
  @ApiProperty({ type: [String] }) storeIds!: string[];
  @ApiProperty({ type: [String] }) storeTypes!: string[];
  @ApiProperty({ type: String, nullable: true }) minItemsMinor!: string | null;
  @ApiProperty() firstOrderOnly!: boolean;
  @ApiProperty() startsAt!: Date;
  @ApiProperty() endsAt!: Date;
  @ApiProperty({ type: String, nullable: true }) budgetMinor!: string | null;
  @ApiProperty({ description: 'Held by orders not yet ended' }) reservedMinor!: string;
  @ApiProperty({ description: 'Used by completed orders' }) spentMinor!: string;
  @ApiProperty({ type: Number, nullable: true }) perCustomerLimit!: number | null;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ description: 'The platform paused it; the merchant cannot resume it' })
  pausedByStaff!: boolean;
  @ApiProperty() version!: number;
  @ApiProperty() createdAt!: Date;
}

export class CodeStoreUseDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ type: String, nullable: true }) storeName!: string | null;
  @ApiProperty({ description: 'Orders holding or having used the code' }) uses!: number;
  @ApiProperty() reservedMinor!: string;
  @ApiProperty() spentMinor!: string;
}

export class CodeStoreDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ type: String, nullable: true }) storeName!: string | null;
}

export class PromoCodeDetailDto extends PromotionDto {
  @ApiProperty({ type: [CodeStoreUseDto], description: 'The 20 stores with the largest amounts' })
  stores!: CodeStoreUseDto[];

  @ApiProperty({
    type: [CodeStoreDto],
    description:
      'Chosen stores that may deliver with their own couriers now: the code never applies there',
  })
  ownCourierStores!: CodeStoreDto[];
}

export class PublicStoreOfferDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
}

export class StoreWithOfferDto {
  @ApiProperty({ type: PublicStoreDto, description: 'The card of the store list' })
  store!: PublicStoreDto;
  @ApiProperty({ type: PublicStoreOfferDto, description: 'Its newest running offer' })
  offer!: PublicStoreOfferDto;
}

export class StaffStoreOfferDto extends PromotionDto {
  @ApiProperty({ type: String, nullable: true }) storeName!: string | null;
}
