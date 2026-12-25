import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';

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

export class OrderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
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
}

export class OrderSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty() customerStatus!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() payableMinor!: string;
  @ApiProperty() confirmedPayableMinor!: string;
  @ApiProperty() createdAt!: Date;
}

export class OrderHistoryDto {
  @ApiProperty({ enum: ORDER_STATUSES, nullable: true, type: String }) fromStatus!: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) toStatus!: string;
  @ApiProperty({ enum: ['CUSTOMER', 'MERCHANT', 'SUPPORT', 'ADMIN', 'SYSTEM'] }) actorType!: string;
  @ApiProperty({ type: String, nullable: true }) reasonCode!: string | null;
  @ApiProperty() createdAt!: Date;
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
  @ApiProperty({ type: TrackingPointDto, description: 'My delivery address' })
  destination!: TrackingPointDto;
  @ApiProperty({ type: TrackingPointDto, nullable: true }) store!: TrackingPointDto | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Approximate straight line, never a road distance (D-020)',
  })
  straightLineMeters!: number | null;
  @ApiProperty({ description: 'Hide a position older than this' }) staleAfterSeconds!: number;
  @ApiProperty({ description: 'Do not ask again sooner than this' }) minIntervalSeconds!: number;
  @ApiProperty({ type: Date, description: 'Server time, to age the position by' }) asOf!: Date;
}
