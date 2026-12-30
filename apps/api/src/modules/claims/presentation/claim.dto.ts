import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CappedPageQuery } from '../../../platform/http/paging.js';
import {
  CLAIM_KINDS,
  CLAIM_RESPONSES,
  CLAIM_RESULTS,
  CLAIM_STATUSES,
  COURIER_FINDINGS,
} from '../domain/claims.js';

const REASONS = [
  'NOT_OFFERED',
  'NOT_DELIVERED',
  'NOT_CASH',
  'CASH_NOT_RECORDED',
  'TOO_LATE',
  'NOTHING_LEFT',
];
const REFUND_STATES = ['WAITING', 'PAID', 'FAILED'];
const OUTCOMES = ['DELIVERED', 'NOT_DELIVERED', 'WITHDRAWN'];
const PROPOSAL_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN'];
const REVIEW_STATUSES = ['PROPOSED', 'CONFIRMED', 'REJECTED'];

// ── requests ────────────────────────────────────────────────────────────────

export class ClaimItemInputDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() orderItemId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(10_000) quantity!: number;
}

export class OpenClaimDto {
  @ApiProperty({ enum: CLAIM_KINDS })
  @IsIn(CLAIM_KINDS)
  kind!: (typeof CLAIM_KINDS)[number];
  @ApiPropertyOptional({ type: String, nullable: true, description: 'At most 500 characters' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string | null;
  @ApiProperty({
    format: 'uuid',
    description: 'A finished ITEM_CLAIM_PHOTO upload by the same account',
  })
  @IsUUID()
  photoFileId!: string;
  @ApiProperty({ type: [ClaimItemInputDto] })
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ClaimItemInputDto)
  items!: ClaimItemInputDto[];
}

export class ReplacementResponseDto {
  @ApiProperty() @IsBoolean() accept!: boolean;
}

export class ReplacementReceivedDto {
  @ApiProperty() @IsBoolean() received!: boolean;
}

export class ClaimAnswerInputDto {
  @ApiProperty({ enum: CLAIM_RESPONSES })
  @IsIn(CLAIM_RESPONSES)
  response!: (typeof CLAIM_RESPONSES)[number];
  @ApiPropertyOptional({ type: String, nullable: true, description: 'At most 500 characters' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string | null;
}

export class OfferReplacementDto {
  @ApiPropertyOptional({ type: String, nullable: true, description: 'At most 500 characters' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string | null;
}

export class ProposeClaimDecisionDto {
  @ApiProperty({ enum: CLAIM_RESULTS })
  @IsIn(CLAIM_RESULTS)
  result!: (typeof CLAIM_RESULTS)[number];
  @ApiPropertyOptional({
    description: 'CAUSE_UNKNOWN only: give goodwill up to the market limit (refused when not set)',
  })
  @IsOptional()
  @IsBoolean()
  goodwill?: boolean;
  @ApiProperty({ description: '3–1000 characters' }) @IsString() @Length(3, 1000) note!: string;
}

export class ApproveClaimDecisionDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string | null;
}

export class RejectClaimDecisionDto {
  @ApiProperty({ description: '3–500 characters' }) @IsString() @Length(3, 500) note!: string;
}

export class ReplacementOutcomeDto {
  @ApiProperty() @IsBoolean() delivered!: boolean;
  @ApiProperty({ description: 'How this is known (3–500 characters)' })
  @IsString()
  @Length(3, 500)
  note!: string;
}

export class CourierReviewInputDto {
  @ApiProperty({ enum: COURIER_FINDINGS })
  @IsIn(COURIER_FINDINGS)
  finding!: (typeof COURIER_FINDINGS)[number];
  @ApiProperty({ description: '3–1000 characters' }) @IsString() @Length(3, 1000) note!: string;
}

export class CourierReviewDecisionDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string | null;
}

export class ClaimsQuery extends CappedPageQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsIn(CLAIM_STATUSES) status?: (typeof CLAIM_STATUSES)[number];
}

// ── responses ───────────────────────────────────────────────────────────────

export class ClaimItemDto {
  @ApiProperty({ format: 'uuid' }) orderItemId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty() quantity!: number;
}

export class PricedClaimItemDto extends ClaimItemDto {
  @ApiProperty({ description: 'What the customer paid for these units, after discounts' })
  amountMinor!: string;
}

export class ClaimReplacementDto {
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() offeredAt!: Date;
  @ApiProperty({ type: Boolean, nullable: true }) accepted!: boolean | null;
  @ApiProperty({ type: String, enum: OUTCOMES, nullable: true }) outcome!: string | null;
}

export class ClaimAnswerDto {
  @ApiProperty({ enum: CLAIM_RESPONSES }) response!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() createdAt!: Date;
}

class ClaimBaseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ enum: CLAIM_KINDS }) kind!: string;
  @ApiProperty({ enum: CLAIM_STATUSES }) status!: string;
  @ApiProperty() wholeOrder!: boolean;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() answersDueAt!: Date;
}

export class CustomerClaimDto extends ClaimBaseDto {
  @ApiProperty() currency!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: [PricedClaimItemDto] }) items!: PricedClaimItemDto[];
  @ApiProperty({ type: String, enum: CLAIM_RESULTS, nullable: true }) result!: string | null;
  @ApiProperty({ type: String, nullable: true }) refundAmountMinor!: string | null;
  @ApiProperty({ type: String, enum: REFUND_STATES, nullable: true }) refundState!: string | null;
  @ApiProperty({ type: ClaimReplacementDto, nullable: true })
  replacement!: ClaimReplacementDto | null;
}

export class ClaimableItemDto {
  @ApiProperty({ format: 'uuid' }) orderItemId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty() claimableQuantity!: number;
}

export class OrderClaimsDto {
  @ApiProperty() canClaim!: boolean;
  @ApiProperty({ type: String, enum: REASONS, nullable: true }) reason!: string | null;
  @ApiProperty({ type: Date, nullable: true }) deadline!: Date | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: [ClaimableItemDto] }) items!: ClaimableItemDto[];
  @ApiProperty({ type: [CustomerClaimDto] }) claims!: CustomerClaimDto[];
}

export class StoreClaimDto extends ClaimBaseDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: [PricedClaimItemDto] }) items!: PricedClaimItemDto[];
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty({ type: ClaimAnswerDto, nullable: true }) answer!: ClaimAnswerDto | null;
  @ApiProperty({ type: ClaimReplacementDto, nullable: true })
  replacement!: ClaimReplacementDto | null;
  @ApiProperty({ type: String, enum: CLAIM_RESULTS, nullable: true }) result!: string | null;
  @ApiProperty({ type: String, nullable: true }) storeDebitMinor!: string | null;
}

export class CourierClaimDto extends ClaimBaseDto {
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, nullable: true }) storeNameAr!: string | null;
  @ApiProperty({ type: [ClaimItemDto] }) items!: ClaimItemDto[];
  @ApiProperty({ type: ClaimAnswerDto, nullable: true }) answer!: ClaimAnswerDto | null;
}

export class ClaimProposalDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: CLAIM_RESULTS }) result!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty() merchantDebitMinor!: string;
  @ApiProperty() commissionMinor!: string;
  @ApiProperty() expenseMinor!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ enum: PROPOSAL_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @ApiProperty() proposedAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
}

export class CourierReviewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: COURIER_FINDINGS }) finding!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ enum: REVIEW_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @ApiProperty() proposedAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
}

export class StaffClaimDto extends ClaimBaseDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ format: 'uuid' }) customerId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty() ownCourier!: boolean;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: [PricedClaimItemDto] }) items!: PricedClaimItemDto[];
  @ApiProperty() itemsMinor!: string;
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty() claimDeadline!: Date;
  @ApiProperty({ type: ClaimAnswerDto, nullable: true }) storeAnswer!: ClaimAnswerDto | null;
  @ApiProperty({ type: ClaimAnswerDto, nullable: true }) courierAnswer!: ClaimAnswerDto | null;
  @ApiProperty() readyToPropose!: boolean;
  @ApiProperty({ type: ClaimReplacementDto, nullable: true })
  replacement!: ClaimReplacementDto | null;
  @ApiProperty({ type: [ClaimProposalDto] }) proposals!: ClaimProposalDto[];
  @ApiProperty({ type: [CourierReviewDto] }) courierReviews!: CourierReviewDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) refundId!: string | null;
  @ApiProperty({ type: String, enum: REFUND_STATES, nullable: true }) refundState!: string | null;
}
