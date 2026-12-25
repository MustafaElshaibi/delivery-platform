import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { CappedPageQuery } from '../../../platform/http/paging.js';

const ANSWERS = ['CONFIRMED', 'DISPUTED'] as const;

export class CoveredOrderDto {
  @ApiProperty({ format: 'uuid' }) paymentId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ description: 'Covered here (minor units)' }) amountMinor!: string;
  @ApiProperty({ description: 'Collected for the order (minor units)' }) collectedMinor!: string;
  @ApiProperty() deliveredAt!: Date;
}

export class HandInAnswerDto {
  @ApiProperty({ enum: ANSWERS }) answer!: string;
  @ApiProperty({ type: String, nullable: true, description: 'What the courier says they gave' })
  claimedMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() answeredAt!: Date;
}

export class HandInDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'CR-000123', description: 'Permanent; numbers may have gaps' })
  receiptNumber!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2 }) currencyExponent!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ description: 'Display name of who received the cash' }) receivedByName!: string;
  @ApiProperty({ description: 'False for hand-ins from before couriers were asked' })
  answerRequested!: boolean;
  @ApiProperty({ type: [CoveredOrderDto] }) orders!: CoveredOrderDto[];
  @ApiProperty({ type: HandInAnswerDto, nullable: true }) answer!: HandInAnswerDto | null;
  @ApiProperty({ type: Date, nullable: true, description: 'When a dispute was reviewed' })
  reviewedAt!: Date | null;
}

export class HandInReviewDto {
  @ApiProperty() reviewedByName!: string;
  @ApiProperty() note!: string;
  @ApiProperty() reviewedAt!: Date;
}

export class CashReceiptDto extends HandInDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() courierName!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ format: 'uuid' }) receivedBy!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: HandInReviewDto, nullable: true }) review!: HandInReviewDto | null;
}

export class CashAttentionDto {
  @ApiProperty({ description: 'Unanswered longer than this (policy courier.cash_remittance)' })
  unansweredAfterHours!: number;
  @ApiProperty({ type: [CashReceiptDto] }) rows!: CashReceiptDto[];
}

export class MyOpenCashOrderDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() deliveredAt!: Date;
  @ApiProperty({ description: 'Recorded at delivery (minor units)' }) collectedMinor!: string;
  @ApiProperty({ description: 'Not handed in yet (minor units)' }) openMinor!: string;
}

export class MyCashShortageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: [CoveredOrderDto] }) orders!: CoveredOrderDto[];
}

export class MyCashDto {
  @ApiProperty({ enum: ['PLATFORM', 'MERCHANT'] }) kind!: string;
  @ApiProperty({ type: String, nullable: true }) employerName!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2 }) currencyExponent!: number;
  @ApiProperty({ description: 'Platform cash in hand (minor units)' }) heldMinor!: string;
  @ApiProperty({ description: 'All open orders (the list holds the oldest 200)' })
  openOrderCount!: number;
  @ApiProperty({ type: [MyOpenCashOrderDto] }) openOrders!: MyOpenCashOrderDto[];
  @ApiProperty({ type: [MyCashShortageDto] }) openShortages!: MyCashShortageDto[];
  @ApiProperty({ type: [HandInDto], description: 'Waiting for my answer, oldest first' })
  awaitingAnswer!: HandInDto[];
}

export class AnswerHandInDto {
  @ApiProperty({ enum: ANSWERS })
  @IsIn(ANSWERS)
  answer!: (typeof ANSWERS)[number];
  @ApiPropertyOptional({ description: 'Required when disputed: minor units the courier gave' })
  @IsOptional()
  @IsString()
  @Matches(/^(0|[1-9][0-9]{0,15})$/)
  claimedMinor?: string;
  @ApiPropertyOptional({ description: 'Required (3–500 characters) when disputed' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

export class ReviewDisputeDto {
  @ApiProperty({ description: '3–500 characters' })
  @IsString()
  @Length(0, 500)
  note!: string;
}

export class HandInPageQuery extends CappedPageQuery {}

export class AttentionQuery {
  @IsUUID()
  marketId!: string;
}
