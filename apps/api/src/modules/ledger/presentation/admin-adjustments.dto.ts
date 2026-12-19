import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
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
import { Type } from 'class-transformer';
import {
  ADJUSTMENT_STATUSES,
  ADJUSTMENT_TEMPLATES,
  REVERSAL_ADJUSTMENT,
} from '../domain/adjustment.js';

const KINDS = [...ADJUSTMENT_TEMPLATES, REVERSAL_ADJUSTMENT] as const;
const PARTY_TYPES = ['MERCHANT', 'COURIER'] as const;
const MINOR = /^[1-9][0-9]{0,14}$/;
const MAX_PAGE = 100;

export class AdjustmentsQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'The nextCursor of the previous page' })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  limit?: number;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() partyId?: string;
  @ApiPropertyOptional({ enum: ADJUSTMENT_STATUSES })
  @IsOptional()
  @IsIn(ADJUSTMENT_STATUSES)
  status?: string;
}

export class ProposeAdjustmentDto {
  @ApiProperty({ enum: KINDS, description: 'A template, or REVERSAL of an existing posting' })
  @IsIn(KINDS)
  kind!: (typeof KINDS)[number];

  @ApiPropertyOptional({ format: 'uuid', description: 'Templates: the market of the party' })
  @IsOptional()
  @IsUUID()
  marketId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Templates: the merchant or courier' })
  @IsOptional()
  @IsUUID()
  partyId?: string;

  @ApiPropertyOptional({ description: 'Templates: whole minor units, at most 15 digits' })
  @IsOptional()
  @IsString()
  @Matches(MINOR)
  amountMinor?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'REVERSAL: the ledger transaction to undo' })
  @IsOptional()
  @IsUUID()
  reversesTransactionId?: string;

  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @Length(3, 500) reason!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A finished private evidence upload by the same account',
  })
  @IsOptional()
  @IsUUID()
  evidenceFileId?: string;
}

export class AdjustmentStepDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2_147_483_647) expectedVersion!: number;
}

export class ApproveAdjustmentDto extends AdjustmentStepDto {
  @ApiProperty({ description: 'The approvalHash of the adjustment' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  expectedHash!: string;
}

export class RejectAdjustmentDto extends AdjustmentStepDto {
  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @Length(3, 500) reason!: string;
}

const NullableId = () => ApiProperty({ format: 'uuid', nullable: true, type: String });
const NullableText = () => ApiProperty({ nullable: true, type: String });
const NullableTime = () => ApiProperty({ format: 'date-time', nullable: true, type: String });

export class AdjustmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: KINDS }) kind!: string;
  @ApiProperty({ nullable: true, type: Number }) ruleVersion!: number | null;
  @ApiProperty({ enum: PARTY_TYPES, nullable: true, type: String }) partyType!: string | null;
  @NullableId() partyId!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Display name of the party; null when unknown',
  })
  partyName!: string | null;
  @ApiProperty({ description: 'Minor units; a reversal shows the total of the original debits' })
  amountMinor!: string;
  @NullableId() reversesTransactionId!: string | null;
  @ApiProperty() reason!: string;
  @NullableId() evidenceFileId!: string | null;
  @ApiProperty({ enum: ADJUSTMENT_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @NullableId() approvedBy!: string | null;
  @NullableId() rejectedBy!: string | null;
  @NullableText() rejectReason!: string | null;
  @NullableTime() decidedAt!: string | null;
  @ApiProperty() approvalHash!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @NullableId() ledgerTransactionId!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AdjustmentPageDto {
  @ApiProperty({ type: [AdjustmentDto] }) items!: AdjustmentDto[];
  @NullableText() nextCursor!: string | null;
}
