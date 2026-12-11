import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

export class AddCartItemDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() storeId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  variantId?: string | null;
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { each: true })
  @ArrayMaxSize(50)
  optionIds?: string[];
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) @Max(1000) quantity!: number;
  @ApiPropertyOptional({ description: 'Empty a cart from another store first (explicit consent)' })
  @IsOptional()
  @IsBoolean()
  replaceCart?: boolean;
}

export class UpdateCartItemDto {
  @ApiProperty({ example: 2 }) @IsInt() @Min(1) @Max(1000) quantity!: number;
}

export class QuoteRequestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() addressId!: string;
  @ApiProperty({
    enum: ['CASH', 'ONLINE'],
    description: 'CASH, or ONLINE where card payment is enabled (ADR-0036)',
  })
  @IsIn(['CASH', 'ONLINE'])
  paymentMethod!: 'CASH' | 'ONLINE';
}

class CartOptionDto {
  @ApiProperty({ format: 'uuid' }) optionId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() priceMinor!: string;
}

export class CartItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) variantId!: string | null;
  @ApiProperty({ type: [String] }) optionIds!: string[];
  @ApiProperty() quantity!: number;
  @ApiProperty({ type: String, nullable: true }) productName!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ type: [CartOptionDto] }) options!: CartOptionDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Current price; the quote decides' })
  unitPriceMinor!: string | null;
  @ApiProperty() available!: boolean;
  @ApiProperty({ type: String, nullable: true, example: 'ITEM_UNAVAILABLE' })
  unavailableReason!: string | null;
}

export class CartDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) storeId!: string | null;
  @ApiProperty({ type: [CartItemDto] }) items!: CartItemDto[];
}

class QuoteLineOptionDto {
  @ApiProperty({ format: 'uuid' }) optionId!: string;
  @ApiProperty() groupName!: string;
  @ApiProperty() name!: string;
  @ApiProperty() priceMinor!: string;
}

export class QuoteLineDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) variantId!: string | null;
  @ApiProperty() productName!: string;
  @ApiProperty({ type: String, nullable: true }) productNameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ type: [QuoteLineOptionDto] }) options!: QuoteLineOptionDto[];
  @ApiProperty() quantity!: number;
  @ApiProperty() unitPriceMinor!: string;
  @ApiProperty() lineTotalMinor!: string;
}

export class QuoteDto {
  @ApiProperty({ format: 'uuid' }) quoteId!: string;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ example: 'YER' }) currency!: string;
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) paymentMethod!: string;
  @ApiProperty({ type: [QuoteLineDto] }) lines!: QuoteLineDto[];
  @ApiProperty() itemsSubtotalMinor!: string;
  @ApiProperty() discountMinor!: string;
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty() serviceFeeMinor!: string;
  @ApiProperty() taxMinor!: string;
  @ApiProperty() exactPayableMinor!: string;
  @ApiProperty({ description: 'Signed cash rounding line (e.g. "50" or "-40"); "0" when none' })
  cashRoundingMinor!: string;
  @ApiProperty({ description: 'What the customer pays' }) payableMinor!: string;
}
