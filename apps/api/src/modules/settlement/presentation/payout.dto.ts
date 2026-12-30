import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmptyObject,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_ALLOCATIONS, PAYOUT_METHODS, PAYOUT_STATUSES } from '../domain/payout.js';
import { PageQuery, PartyStatementDetailDto } from './settlement.dto.js';

const MINOR = /^[1-9][0-9]{0,14}$/;
const MANUAL_METHODS = ['BANK_TRANSFER', 'CASH'] as const;
const DESTINATION_METHODS = ['BANK_TRANSFER', 'CASH', 'PROVIDER'] as const;
const PARTY_TYPES = ['MERCHANT', 'COURIER'] as const;

export class PayoutsQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() partyId?: string;
  @ApiPropertyOptional({ enum: PAYOUT_STATUSES })
  @IsOptional()
  @IsIn(PAYOUT_STATUSES)
  status?: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only payouts with an allocation to this statement',
  })
  @IsOptional()
  @IsUUID()
  statementId?: string;
}

export class DestinationsQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() partyId?: string;
}

export class CollectionsQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() statementId?: string;
  @ApiPropertyOptional({ enum: ['RECORDED', 'CONFIRMED', 'REJECTED'] })
  @IsOptional()
  @IsIn(['RECORDED', 'CONFIRMED', 'REJECTED'])
  status?: string;
}

/** Write-only: these values are encrypted and never returned. */
export class DestinationDetailsDto {
  @ApiProperty({ description: 'Account holder, or who receives the cash' })
  @IsString()
  @Length(2, 120)
  name!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) bankName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(4, 50) accountNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(15, 50) iban?: string;
  @ApiPropertyOptional({ description: 'Cash only, E.164' })
  @IsOptional()
  @IsString()
  @Length(7, 30)
  phone?: string;
}

export class ProposeDestinationDto {
  @ApiProperty({ enum: PARTY_TYPES }) @IsIn(PARTY_TYPES) partyType!: (typeof PARTY_TYPES)[number];
  @ApiProperty({ format: 'uuid', description: 'Merchant id or courier user id' })
  @IsUUID()
  partyId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiProperty({ enum: DESTINATION_METHODS })
  @IsIn(DESTINATION_METHODS)
  method!: (typeof DESTINATION_METHODS)[number];
  @ApiProperty({ type: DestinationDetailsDto })
  @IsObject()
  @IsNotEmptyObject()
  @ValidateNested()
  @Type(() => DestinationDetailsDto)
  details!: DestinationDetailsDto;
}

export class CloseReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @Length(3, 500) reason!: string;
}

export class AllocationDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() statementId!: string;
  @ApiProperty({ description: 'Minor units' }) @IsString() @Matches(MINOR) amountMinor!: string;
}

export class PreparePayoutDto {
  @ApiProperty({ enum: PARTY_TYPES }) @IsIn(PARTY_TYPES) partyType!: (typeof PARTY_TYPES)[number];
  @ApiProperty({ format: 'uuid' }) @IsUUID() partyId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiProperty({ enum: PAYOUT_METHODS })
  @IsIn(PAYOUT_METHODS)
  method!: (typeof PAYOUT_METHODS)[number];
  @ApiProperty({ format: 'uuid' }) @IsUUID() destinationId!: string;

  @ApiPropertyOptional({ type: [AllocationDto], description: 'Or give amountMinor' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ALLOCATIONS)
  @ValidateNested({ each: true })
  @Type(() => AllocationDto)
  allocations?: AllocationDto[];

  @ApiPropertyOptional({ description: 'Allocated to the oldest statements first' })
  @IsOptional()
  @IsString()
  @Matches(MINOR)
  amountMinor?: string;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() retryOfPayoutId?: string;
}

export class PayoutStepDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2_147_483_647) expectedVersion!: number;
}

export class ApprovePayoutDto extends PayoutStepDto {
  @ApiProperty({ description: 'The approvalHash of the payout' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  expectedHash!: string;
}

export class PayoutReasonDto extends PayoutStepDto {
  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @Length(3, 500) reason!: string;
}

export class SendPayoutDto extends PayoutStepDto {
  @ApiProperty({ description: 'Bank reference, or the cash handover reference' })
  @IsString()
  @Length(3, 200)
  externalReference!: string;
}

export class PayoutOutcomeDto extends PayoutStepDto {
  @ApiProperty({ description: 'Bank reference or statement line, or signed receipt number' })
  @IsString()
  @Length(3, 200)
  evidenceReference!: string;
}

export class FailPayoutDto extends PayoutOutcomeDto {
  @ApiPropertyOptional({ pattern: '^[A-Z][A-Z0-9_]{2,59}$' })
  @IsOptional()
  @Matches(/^[A-Z][A-Z0-9_]{2,59}$/)
  failureCode?: string;
}

export class RecordFeeDto extends PayoutStepDto {
  @ApiProperty({
    description: 'The confirmed fee in minor units (provider data or bank statement)',
  })
  @IsString()
  @Matches(MINOR)
  feeMinor!: string;

  @ApiProperty({ description: 'The provider report or the bank statement line' })
  @IsString()
  @Length(3, 200)
  reference!: string;
}

export class NotFoundProposalDto extends PayoutStepDto {
  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @Length(3, 500) reason!: string;
}

export class ProposeReturnDto extends PayoutStepDto {
  @ApiProperty({ description: 'The bank return notice or statement line' })
  @IsString()
  @Length(3, 200)
  evidenceReference!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A finished PAYOUT_EVIDENCE upload by the same account',
  })
  @IsOptional()
  @IsUUID()
  evidenceFileId?: string;
}

export class RecordCollectionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() statementId!: string;
  @ApiProperty({ description: 'Minor units' }) @IsString() @Matches(MINOR) amountMinor!: string;
  @ApiProperty({ enum: MANUAL_METHODS })
  @IsIn(MANUAL_METHODS)
  channel!: (typeof MANUAL_METHODS)[number];
  @ApiProperty() @IsString() @Length(3, 200) externalReference!: string;
}

export class AllocationViewDto {
  @ApiProperty({ format: 'uuid' }) statementId!: string;
  @ApiProperty() amountMinor!: string;
}

const Id = () => ApiProperty({ format: 'uuid' });
const NullableId = () => ApiProperty({ format: 'uuid', nullable: true, type: String });
const NullableText = () => ApiProperty({ nullable: true, type: String });
const NullableTime = () => ApiProperty({ format: 'date-time', nullable: true, type: String });

export class PayoutCaseDto {
  @Id() id!: string;
  @ApiProperty({
    enum: [
      'UNKNOWN_OUTCOME',
      'PROCESSING_STALE',
      'AMOUNT_MISMATCH',
      'NOT_FOUND_PROPOSED',
      'RETURN_REPORTED',
      'CONTRADICTORY_EVIDENCE',
    ],
  })
  kind!: string;
  @ApiProperty({ enum: ['OPEN', 'RESOLVED'] }) status!: string;
  @ApiProperty() checks!: number;
  @NullableTime() nextCheckAt!: string | null;
  @NullableTime() escalatedAt!: string | null;
  @NullableId() proposedBy!: string | null;
  @NullableId() approvedBy!: string | null;
  @NullableText() resolution!: string | null;
  @NullableText() observedAmountMinor!: string | null;
  @NullableText() observedCurrency!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @NullableTime() resolvedAt!: string | null;
}

export class PayoutDto {
  @Id() id!: string;
  @ApiProperty({ enum: PARTY_TYPES }) partyType!: string;
  @Id() partyId!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Display name of the party; null when unknown',
  })
  partyName!: string | null;
  @Id() marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() stream!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ enum: PAYOUT_METHODS }) method!: string;
  @ApiProperty({ enum: PAYOUT_STATUSES }) status!: string;
  @ApiProperty() version!: number;
  @ApiProperty() approvalHash!: string;
  @Id() destinationId!: string;
  @ApiProperty() destinationVersion!: number;
  @ApiProperty() maskedDestination!: string;
  @ApiProperty({ type: [AllocationViewDto] }) allocations!: AllocationViewDto[];
  @Id() preparedBy!: string;
  @NullableId() approvedBy!: string | null;
  @NullableId() executedBy!: string | null;
  @NullableId() confirmedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @NullableTime() processingAt!: string | null;
  @NullableTime() outcomeAt!: string | null;
  @NullableText() externalReference!: string | null;
  @NullableText() evidenceReference!: string | null;
  @NullableText() failureCode!: string | null;
  @NullableText() closeReason!: string | null;
  @NullableId() ledgerTransactionId!: string | null;
  @NullableId() retryOfPayoutId!: string | null;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'A payout not sent yet waits until this instant (D-074l); otherwise null',
  })
  payableFrom!: string | null;
  @NullableText() providerKey!: string | null;
  @NullableText() providerRef!: string | null;
  @NullableTime() unknownSince!: string | null;
  @ApiProperty({ description: 'Minor units; 0 until a fee is confirmed' }) feeMinor!: string;
  @NullableText() feeReference!: string | null;
  @NullableId() feeLedgerTransactionId!: string | null;
  @NullableTime() returnedAt!: string | null;
  @NullableText() returnEvidenceReference!: string | null;
  @NullableId() returnLedgerTransactionId!: string | null;
  @ApiProperty({ type: [PayoutCaseDto] }) cases!: PayoutCaseDto[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class DestinationDto {
  @Id() id!: string;
  @ApiProperty({ enum: PARTY_TYPES }) partyType!: string;
  @Id() partyId!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Display name of the party; null when unknown',
  })
  partyName!: string | null;
  @Id() marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() method!: string;
  @ApiProperty() version!: number;
  @ApiProperty({
    enum: ['PENDING_VERIFICATION', 'VERIFIED', 'REVERIFICATION_REQUIRED', 'REJECTED', 'RETIRED'],
    description:
      'REVERIFICATION_REQUIRED: a payout to this account was returned by the bank; no payout is prepared, approved or sent to it until it is verified again (only with the policy settlement.destination_after_return).',
  })
  status!: string;
  @ApiProperty({ description: 'Last four characters only' }) maskedDetails!: string;
  @Id() proposedBy!: string;
  @NullableId() verifiedBy!: string | null;
  @NullableText() closeReason!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  reverificationRequiredAt!: string | null;
  @NullableId() reverificationPayoutId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class CollectionDto {
  @Id() id!: string;
  @Id() statementId!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty() channel!: string;
  @ApiProperty() externalReference!: string;
  @ApiProperty({ enum: ['RECORDED', 'CONFIRMED', 'REJECTED'] }) status!: string;
  @Id() recordedBy!: string;
  @NullableId() confirmedBy!: string | null;
  @NullableText() rejectReason!: string | null;
  @NullableId() ledgerTransactionId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @NullableTime() decidedAt!: string | null;
}

export class PayoutPageDto {
  @ApiProperty({ type: [PayoutDto] }) items!: PayoutDto[];
  @NullableText() nextCursor!: string | null;
}
export class DestinationPageDto {
  @ApiProperty({ type: [DestinationDto] }) items!: DestinationDto[];
  @NullableText() nextCursor!: string | null;
}
export class CollectionPageDto {
  @ApiProperty({ type: [CollectionDto] }) items!: CollectionDto[];
  @NullableText() nextCursor!: string | null;
}

export class PartyPayoutDto {
  @Id() id!: string;
  @ApiProperty({ enum: PAYOUT_STATUSES }) status!: string;
  @ApiProperty({ enum: PAYOUT_METHODS }) method!: string;
  @ApiProperty({ description: 'The part of this statement' }) amountMinor!: string;
  @ApiProperty() totalAmountMinor!: string;
  @ApiProperty() maskedDestination!: string;
  @NullableTime() sentAt!: string | null;
  @NullableTime() outcomeAt!: string | null;
}

export class PartyStatementWithPayoutsDto extends PartyStatementDetailDto {
  @ApiProperty({ type: [PartyPayoutDto] }) payouts!: PartyPayoutDto[];
}

/** A delivery fee that moved from the merchant to the platform (D-014). */
export class FeeOwnershipChangeDto {
  @Id() orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() deliveryFeeMinor!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({
    enum: [
      'STORE_LEG_TIMEOUT',
      'STORE_LEG_DECLINED',
      'NO_STORE_COURIER',
      'STORE_DEBT_LIMIT',
      'STAFF',
    ],
  })
  reason!: string;
  @ApiProperty({ format: 'date-time' }) changedAt!: string;
}

export class MerchantStatementDetailDto extends PartyStatementWithPayoutsDto {
  @ApiProperty({ type: [FeeOwnershipChangeDto] })
  feeOwnershipChanges!: FeeOwnershipChangeDto[];
}
