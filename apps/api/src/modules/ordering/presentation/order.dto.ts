import { RouteLineDto } from '../../delivery/delivery.public.js';
import { ArrivalRangeDto, DELIVERY_PROVIDERS } from '../../merchants/merchants.public.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DeliveryWindowDto } from '../../merchants/merchants.public.js';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import {
  DELIVERY_INSTRUCTIONS,
  type DeliveryInstruction,
} from '../domain/delivery-instructions.js';
import { TIMELINE_STEPS } from '../domain/order-timeline.js';
import { CartDto } from './cart.dto.js';

export class PlaceOrderDto {
  @ApiProperty({ format: 'uuid', description: 'The quote the customer confirmed' })
  @IsUUID()
  quoteId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() addressId!: string;
  @ApiProperty({
    enum: ['CASH', 'ONLINE'],
    description: 'CASH, or ONLINE where card payment is enabled (ADR-0036)',
  })
  @IsIn(['CASH', 'ONLINE'])
  paymentMethod!: 'CASH' | 'ONLINE';
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Note for the store' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  notes?: string | null;
  @ApiPropertyOptional({
    enum: ['REMOVE_AND_CONTINUE', 'ASK_ME', 'CANCEL_ORDER'],
    description: 'Required for grocery stores (D-015); ignored otherwise',
  })
  @IsOptional()
  @IsIn(['REMOVE_AND_CONTINUE', 'ASK_ME', 'CANCEL_ORDER'])
  missingItemsPolicy?: 'REMOVE_AND_CONTINUE' | 'ASK_ME' | 'CANCEL_ORDER' | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '1000000',
    description:
      'Cash only: which note you will pay with (minor units). Omit when not known; the total itself means exact. 422 PAYS_WITH_TOO_LOW below the total.',
  })
  @IsOptional()
  @Matches(/^(0|[1-9][0-9]{0,15})$/)
  customerPaysWithMinor?: string | null;
  @ApiPropertyOptional({
    enum: DELIVERY_INSTRUCTIONS,
    isArray: true,
    description: 'What the courier should do at the door; each at most once',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(DELIVERY_INSTRUCTIONS, { each: true })
  deliveryInstructions?: DeliveryInstruction[];
}

class OrderItemOptionDto {
  @ApiProperty() groupName!: string;
  @ApiProperty() name!: string;
  @ApiProperty() priceMinor!: string;
}

class OrderItemDto {
  @ApiProperty({ format: 'uuid', description: 'Names the line in amendments and refunds' })
  orderItemId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) productId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) variantId!: string | null;
  @ApiProperty() productName!: string;
  @ApiProperty({ type: String, nullable: true }) productNameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ type: [OrderItemOptionDto] }) options!: OrderItemOptionDto[];
  @ApiProperty() quantity!: number;
  @ApiProperty() unitPriceMinor!: string;
  @ApiProperty() lineTotalMinor!: string;
  @ApiProperty({ description: "This line's part of the discount" }) discountShareMinor!: string;
}

class OrderDiscountDto {
  @ApiProperty({ description: 'Name of the offer or code' }) label!: string;
  @ApiProperty({ type: String, nullable: true }) labelAr!: string | null;
  @ApiProperty() amountMinor!: string;
}

class OrderTotalsDto {
  @ApiProperty() itemsSubtotalMinor!: string;
  @ApiProperty() discountMinor!: string;
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty() serviceFeeMinor!: string;
  @ApiProperty() taxMinor!: string;
  @ApiProperty() exactPayableMinor!: string;
  @ApiProperty({ description: 'Signed cash rounding line' }) cashRoundingMinor!: string;
  @ApiProperty() payableMinor!: string;
}

class OrderLocationDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
}

class OrderAddressDto {
  @ApiProperty() label!: string;
  @ApiProperty() details!: string;
  @ApiProperty({ type: String, nullable: true }) courierNotes!: string | null;
  @ApiProperty({ enum: DELIVERY_INSTRUCTIONS, isArray: true })
  deliveryInstructions!: DeliveryInstruction[];
  @ApiProperty({ type: String, nullable: true }) contactName!: string | null;
  @ApiProperty() contactPhone!: string;
  @ApiProperty({ type: OrderLocationDto }) location!: OrderLocationDto;
}

class OrderPaymentDto {
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) method!: string;
  @ApiProperty({ example: 'EXPECTED' }) status!: string;
  @ApiProperty() expectedMinor!: string;
}

export class OrderCashCheckDto {
  @ApiProperty({ description: 'The cash total of the order' }) dueMinor!: string;
  @ApiProperty({ description: 'What the courier recorded' }) recordedMinor!: string;
  @ApiProperty({ description: 'recorded − due (negative: less than the total)' })
  differenceMinor!: string;
  @ApiProperty({ type: String, nullable: true, enum: ['CORRECT', 'TIP', 'NOT_TIP', 'WRONG'] })
  answer!: string | null;
  @ApiProperty({ type: String, nullable: true }) customerAmountMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) tipAmountMinor!: string | null;
  @ApiProperty({ type: Date, nullable: true }) answeredAt!: Date | null;
  @ApiProperty({ description: 'No answer yet and still in time (policy payments.cash_answer)' })
  canAnswer!: boolean;
  @ApiProperty({
    description: 'TIP may be answered: more was recorded and no refund of it is reserved or paid',
  })
  canTip!: boolean;
  @ApiProperty() answerBy!: Date;
}

const ORDER_STATUSES = [
  'AWAITING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'COMPLETED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'FULFILLMENT_FAILED',
];

class ProposedAmendmentLineDto {
  @ApiProperty({ format: 'uuid' }) orderItemId!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty() lineTotalMinor!: string;
  @ApiProperty() discountShareMinor!: string;
}

export class PendingAmendmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() deadlineAt!: Date;
  @ApiProperty({
    enum: ['CANCEL', 'REMOVE_AND_CONTINUE'],
    description: 'What happens if the customer does not answer by deadlineAt',
  })
  onExpiry!: 'CANCEL' | 'REMOVE_AND_CONTINUE';
  @ApiProperty() proposedPayableMinor!: string;
  @ApiProperty({ description: 'The discount the order would have if approved' })
  proposedDiscountMinor!: string;
  @ApiProperty({ type: [ProposedAmendmentLineDto] }) lines!: ProposedAmendmentLineDto[];
}

export class OrderReviewSummaryDto {
  @ApiProperty({ description: 'A first review is accepted now (the API checks again)' })
  canReview!: boolean;
  @ApiProperty({ description: 'The customer already reviewed this order' })
  reviewed!: boolean;
}

/** D-175: kept from the quote, so it never moves after the order. */
export class OrderArrivalDto extends ArrivalRangeDto {
  @ApiProperty({ type: Date, nullable: true, description: 'Null until the store accepts' })
  earliest!: Date | null;
  @ApiProperty({ type: Date, nullable: true, description: 'Null until the store accepts' })
  latest!: Date | null;
  @ApiProperty({ description: 'The latest time has passed and it is still under way' })
  isLate!: boolean;
}

export class SellerDto {
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, nullable: true }) storeNameAr!: string | null;
}

export class OrderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '48213907', description: 'The reference people read out' })
  orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: SellerDto, description: 'Who sells, as recorded on the order' })
  seller!: SellerDto;
  @ApiProperty({ enum: DELIVERY_PROVIDERS, description: 'Who delivers (D-014)' })
  deliveryProvider!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty({ example: 'WAITING_FOR_STORE', description: 'Computed on the server (§6)' })
  customerStatus!: string;
  @ApiPropertyOptional({ description: 'A courier holds the delivery (before pickup)' })
  courierAssigned?: boolean;
  @ApiProperty({ type: String, nullable: true, example: 'SEARCHING' })
  deliveryStatus!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) paymentMethod!: string;
  @ApiProperty({ example: 'YER' }) currency!: string;
  @ApiProperty({ description: 'Original confirmed total before revisions' })
  confirmedPayableMinor!: string;
  @ApiProperty({ type: PendingAmendmentDto, nullable: true })
  pendingAmendment!: PendingAmendmentDto | null;
  @ApiProperty({ type: [OrderItemDto] }) items!: OrderItemDto[];
  @ApiProperty({ type: OrderDiscountDto, nullable: true }) discount!: OrderDiscountDto | null;
  @ApiProperty({ type: OrderTotalsDto }) totals!: OrderTotalsDto;
  @ApiProperty({ type: OrderAddressDto }) address!: OrderAddressDto;
  @ApiProperty({ type: String, nullable: true }) notes!: string | null;
  @ApiProperty({ type: String, nullable: true }) missingItemsPolicy!: string | null;
  @ApiProperty({ type: OrderPaymentDto, nullable: true }) payment!: OrderPaymentDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The note the customer said they will pay with (cash orders)',
  })
  customerPaysWithMinor!: string | null;
  @ApiProperty({
    description: 'The customer chose the exact amount: show that, not customerPaysWithMinor',
  })
  customerPaysExact!: boolean;
  @ApiProperty({
    type: OrderCashCheckDto,
    nullable: true,
    description: 'Set once the cash was collected at delivery',
  })
  cashCheck!: OrderCashCheckDto | null;
  @ApiProperty({ type: Date, nullable: true }) placedAt!: Date | null;
  @ApiProperty({ type: Date, nullable: true }) acceptanceDeadline!: Date | null;
  @ApiProperty({ type: String, nullable: true }) closedReason!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiPropertyOptional({
    type: OrderReviewSummaryDto,
    description: 'Present on GET /orders/:orderId (T-REVIEW-001)',
  })
  review?: OrderReviewSummaryDto;
  @ApiProperty({
    type: DeliveryWindowDto,
    nullable: true,
    description: 'Set for an order for a later time (T-ORDER-011)',
  })
  deliveryWindow!: DeliveryWindowDto | null;
  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'A later order can be cancelled free until then, also after acceptance (D-109)',
  })
  cancellationDeadline!: Date | null;
  @ApiProperty({ description: 'Whether the customer can cancel the order themself now' })
  customerCanCancel!: boolean;
  @ApiProperty({
    type: Date,
    nullable: true,
    description:
      'About when the store will have it ready, from its own usual preparation time. Null unless it is being prepared, and once that time has passed. Not an arrival time',
  })
  readyAround!: Date | null;
  @ApiPropertyOptional({
    type: OrderArrivalDto,
    nullable: true,
    description:
      'The arrival time the customer was shown (D-175). Null for a later time, once it ended, or without one',
  })
  arrival?: OrderArrivalDto | null;
}

export class OrderSummaryItemDto {
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty() quantity!: number;
}

export class OrderSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '48213907', description: 'The reference people read out' })
  orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, nullable: true }) storeNameAr!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Square picture; null = none' })
  storeLogoUrl!: string | null;
  @ApiProperty({ description: "Icon key of the store's type, for a store without a logo" })
  storeIcon!: string;
  @ApiProperty({
    type: [OrderSummaryItemDto],
    description: 'What is still in the order, after changes',
  })
  items!: OrderSummaryItemDto[];
  @ApiProperty({
    type: Date,
    nullable: true,
    description:
      'About when the store will have it ready, from its own usual preparation time. Null unless it is being prepared, and once that time has passed. Not an arrival time',
  })
  readyAround!: Date | null;
  @ApiPropertyOptional({
    type: OrderArrivalDto,
    nullable: true,
    description:
      'The arrival time the customer was shown (D-175). Null for a later time, once it ended, or without one',
  })
  arrival?: OrderArrivalDto | null;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty() customerStatus!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ example: 2, description: 'Digits after the point of its amounts' })
  currencyExponent!: number;
  @ApiProperty() payableMinor!: string;
  @ApiProperty() confirmedPayableMinor!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: DeliveryWindowDto, nullable: true })
  deliveryWindow!: DeliveryWindowDto | null;
}

export class OrderHistoryDto {
  @ApiProperty({ enum: ORDER_STATUSES, nullable: true, type: String }) fromStatus!: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) toStatus!: string;
  @ApiProperty({ enum: ['CUSTOMER', 'MERCHANT', 'SUPPORT', 'ADMIN', 'SYSTEM'] }) actorType!: string;
  @ApiProperty({ type: String, nullable: true }) reasonCode!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class OrderTimelineDto {
  @ApiProperty({ enum: TIMELINE_STEPS }) step!: string;
  @ApiProperty() at!: Date;
}

/** The delivery code of one of my orders (D-025). `pin` only in the response that issued it. */
export class DeliveryPinDto {
  @ApiProperty({ description: 'False: this order needs no code at handover' })
  pinRequired!: boolean;
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Changes when another courier takes over: a cached code is then void',
  })
  confirmationId!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['NOT_ISSUED', 'ACTIVE', 'EXPIRED', 'LOCKED', 'CONFIRMED'],
    description: 'Null until a courier is assigned and after the delivery ended',
  })
  state!: string | null;
  @ApiProperty({ type: Date, nullable: true }) expiresAt!: Date | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Wrong codes the courier may still enter',
  })
  attemptsLeft!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'New codes the customer may still ask for (409 PIN_ISSUE_LIMIT after that)',
  })
  issuesLeft!: number | null;
  @ApiPropertyOptional({
    example: '042715',
    description: 'Read it out to the courier at the door. Never share it before.',
  })
  pin?: string;
}

class TrackingPointDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
}

class TrackingPositionDto extends TrackingPointDto {
  @ApiProperty({ type: Date }) recordedAt!: Date;
}

export class TrackingDto {
  @ApiProperty({ enum: ['NOT_STARTED', 'ON_THE_WAY', 'UNAVAILABLE', 'ENDED'] })
  state!: string;
  @ApiProperty({
    type: TrackingPositionDto,
    nullable: true,
    description: 'The courier, rounded by the server; only while ON_THE_WAY',
  })
  position!: TrackingPositionDto | null;
  @ApiProperty({
    enum: ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'],
    nullable: true,
    description: 'What the courier drives; only with a position',
  })
  vehicleType!: string | null;
  @ApiProperty({ type: TrackingPointDto, description: 'My delivery address' })
  destination!: TrackingPointDto;
  @ApiProperty({ type: TrackingPointDto, nullable: true }) store!: TrackingPointDto | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Approximate straight line, never a road distance (D-020)',
  })
  straightLineMeters!: number | null;
  @ApiProperty({
    type: RouteLineDto,
    nullable: true,
    description: 'The road from the position to me; null without a position or a routing provider',
  })
  route!: RouteLineDto | null;
  @ApiProperty({ description: 'Hide a position older than this' }) staleAfterSeconds!: number;
  @ApiProperty({ description: 'Do not ask again sooner than this' }) minIntervalSeconds!: number;
  @ApiProperty({ type: Date, description: 'Server time, to age the position by' }) asOf!: Date;
}

class ReceiptSellerDto extends SellerDto {
  @ApiProperty() merchantName!: string;
  @ApiProperty({ type: String, nullable: true }) merchantNameAr!: string | null;
}

class ReceiptOptionDto {
  @ApiProperty() groupName!: string;
  @ApiProperty() name!: string;
  @ApiProperty() priceMinor!: string;
}

class ReceiptItemDto {
  @ApiProperty() productName!: string;
  @ApiProperty({ type: String, nullable: true }) productNameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ type: [ReceiptOptionDto] }) options!: ReceiptOptionDto[];
  @ApiProperty({ type: 'integer' }) quantity!: number;
  @ApiProperty({ description: 'Without options' }) unitPriceMinor!: string;
  @ApiProperty({ description: '(unit price + options) x quantity' }) lineTotalMinor!: string;
}

class ReceiptTotalsDto {
  @ApiProperty() itemsSubtotalMinor!: string;
  @ApiProperty() discountMinor!: string;
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty() serviceFeeMinor!: string;
  @ApiProperty() taxMinor!: string;
  @ApiProperty({ description: 'Signed' }) cashRoundingMinor!: string;
  @ApiProperty({ description: 'items - discount + fees + tax + rounding' })
  payableMinor!: string;
}

class ReceiptPaymentDto {
  @ApiProperty({ enum: ['CASH', 'ONLINE'] }) method!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'What the courier recorded (cash) or what was captured (online)',
  })
  paidMinor!: string | null;
}

class ReceiptRefundDto {
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ example: '2027-02-07 14:05' }) refundedAtLocal!: string;
}

class ReceiptSupportDto {
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
}

/**
 * The receipt of a delivered order (T-ORDER-014), from the order's own records. It is not a tax
 * invoice. The `...Local` times are in the zone named by `timeZone`.
 */
export class ReceiptDto {
  @ApiProperty({ example: '#6789AB', description: 'The order number, used as receipt number' })
  number!: string;
  @ApiProperty({ example: 'YER' }) currency!: string;
  @ApiProperty({ type: 'integer' }) currencyExponent!: number;
  @ApiProperty({ example: 'Asia/Aden' }) timeZone!: string;
  @ApiProperty() orderedAt!: Date;
  @ApiProperty({ example: '2027-02-07 13:30' }) orderedAtLocal!: string;
  @ApiProperty() deliveredAt!: Date;
  @ApiProperty({ example: '2027-02-07 14:05' }) deliveredAtLocal!: string;
  @ApiProperty({
    type: DeliveryWindowDto,
    nullable: true,
    description: 'The chosen window of an order for a later time',
  })
  deliveryWindow!: DeliveryWindowDto | null;
  @ApiProperty({ type: ReceiptSellerDto }) seller!: ReceiptSellerDto;
  @ApiProperty({ enum: ['WASSEL', 'STORE'], description: "The delivering courier's side" })
  deliveredBy!: string;
  @ApiProperty({ type: [ReceiptItemDto] }) items!: ReceiptItemDto[];
  @ApiProperty({ type: OrderDiscountDto, nullable: true }) discount!: OrderDiscountDto | null;
  @ApiProperty({ type: ReceiptTotalsDto }) totals!: ReceiptTotalsDto;
  @ApiProperty({ type: ReceiptPaymentDto }) payment!: ReceiptPaymentDto;
  @ApiProperty({ type: [ReceiptRefundDto] }) refunds!: ReceiptRefundDto[];
  @ApiProperty({ type: ReceiptSupportDto, nullable: true }) support!: ReceiptSupportDto | null;
}

export class ReorderRequestDto {
  @ApiPropertyOptional({
    description: 'Empty what the cart already holds first (explicit consent)',
  })
  @IsOptional()
  @IsBoolean()
  replaceCart?: boolean;
}

export class ReorderChangeDto {
  @ApiProperty({ description: 'As recorded on the old order' }) productName!: string;
  @ApiProperty({ type: String, nullable: true }) productNameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({
    enum: ['REMOVED', 'UNAVAILABLE', 'OPTION_GONE', 'OPTIONS_CHANGED', 'PRESCRIPTION', 'STOCK'],
  })
  reason!: string;
  @ApiProperty() orderedQuantity!: number;
  @ApiProperty({ description: '0 = left out; otherwise reduced to the stock there is' })
  addedQuantity!: number;
}

export class ReorderPriceChangeDto {
  @ApiProperty() productName!: string;
  @ApiProperty({ type: String, nullable: true }) productNameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ description: 'One unit with its options, on the old order' })
  oldUnitPriceMinor!: string;
  @ApiProperty({ description: 'The same today; the quote decides' }) newUnitPriceMinor!: string;
}

export class ReorderDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ example: 'YER' }) currency!: string;
  @ApiProperty({ description: 'False when nothing can be bought; the cart is then untouched' })
  filled!: boolean;
  @ApiProperty({ type: [ReorderChangeDto] }) changes!: ReorderChangeDto[];
  @ApiProperty({ type: [ReorderPriceChangeDto] }) priceChanges!: ReorderPriceChangeDto[];
  @ApiProperty({ type: CartDto }) cart!: CartDto;
}
