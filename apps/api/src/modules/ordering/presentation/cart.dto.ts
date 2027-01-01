import {
  ArrivalRangeDto,
  DELIVERY_PROVIDERS,
  DeliveryWindowDto,
} from '../../merchants/merchants.public.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Max,
  Min,
  Matches,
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

  @ApiPropertyOptional({
    description:
      'A platform promo code. It replaces a store offer only when worth more (promoNotice says so). ' +
      '422 PROMO_CODE_UNKNOWN, PROMO_CODE_ENDED, PROMO_CODE_EXHAUSTED, PROMO_CODE_NOT_APPLICABLE, PROMO_CODE_ALREADY_USED',
  })
  @IsOptional()
  @Matches(/^[A-Za-z0-9]{4,20}$/)
  promoCode?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description:
      'For a later time: the startsAt of one of GET /checkout/windows. Cash only. 422 ' +
      'LATER_ORDERS_UNAVAILABLE, DELIVERY_WINDOW_UNAVAILABLE, DELIVERY_WINDOW_FULL, ' +
      'CASH_LATER_ORDER_NOT_ELIGIBLE',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  windowStartsAt?: string;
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
  @ApiProperty({ description: "This line's part of the discount" }) discountShareMinor!: string;
}

export class QuoteDiscountDto {
  @ApiProperty({ description: 'Name of the offer or code' }) label!: string;
  @ApiProperty({ type: String, nullable: true }) labelAr!: string | null;
  @ApiProperty() amountMinor!: string;
}

export class QuoteDto {
  @ApiProperty({ format: 'uuid' }) quoteId!: string;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ description: 'Who sells' }) storeName!: string;
  @ApiProperty({ type: String, nullable: true }) storeNameAr!: string | null;
  @ApiProperty({ enum: DELIVERY_PROVIDERS, description: 'Who delivers (D-014)' })
  deliveryProvider!: string;
  @ApiProperty({ example: 'YER' }) currency!: string;
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) paymentMethod!: string;
  @ApiProperty({
    description:
      'Whether this order could be paid online, whatever method the quote is for. Ask for a new quote to change the method',
  })
  onlineAvailable!: boolean;
  @ApiProperty({ type: [QuoteLineDto] }) lines!: QuoteLineDto[];
  @ApiProperty() itemsSubtotalMinor!: string;
  @ApiProperty() discountMinor!: string;
  @ApiProperty({ type: QuoteDiscountDto, nullable: true }) discount!: QuoteDiscountDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['PROMO_STORE_OFFER_BETTER', 'PROMO_DISCOUNT_EXCEEDS_TOTAL'],
    description: 'Why the entered code, or any discount, is not applied',
  })
  promoNotice!: string | null;
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty() serviceFeeMinor!: string;
  @ApiProperty() taxMinor!: string;
  @ApiProperty() exactPayableMinor!: string;
  @ApiProperty({ description: 'Signed cash rounding line (e.g. "50" or "-40"); "0" when none' })
  cashRoundingMinor!: string;
  @ApiProperty({ description: 'What the customer pays' }) payableMinor!: string;
  @ApiProperty({
    type: DeliveryWindowDto,
    nullable: true,
    description: 'The chosen window of an order for a later time; null for now',
  })
  deliveryWindow!: DeliveryWindowDto | null;
  @ApiPropertyOptional({
    type: ArrivalRangeDto,
    nullable: true,
    description:
      'About when it arrives (D-175). The order keeps it. Null for a later time or where staff switched it off',
  })
  arrival?: ArrivalRangeDto | null;
  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'Until when cancelling stays free after the store accepts (D-109)',
  })
  cancellationDeadline!: Date | null;
}

export class CheckoutWindowsQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() storeId!: string;
}

export class OfferedWindowDto extends DeliveryWindowDto {
  @ApiProperty({ description: 'Until when cancelling stays free after the store accepts' })
  cancellationDeadline!: Date;
}

export class CheckoutWindowsDto {
  @ApiProperty({ description: 'False when the store takes no order for a later time' })
  offered!: boolean;
  @ApiProperty({
    type: [OfferedWindowDto],
    description: 'Earliest first; full windows are left out. Empty when nothing can be chosen',
  })
  windows!: OfferedWindowDto[];
}
