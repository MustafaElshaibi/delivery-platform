import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, Length } from 'class-validator';
import {
  MERCHANT_DOCUMENT_TYPES as TYPES,
  type MerchantDocumentTypeValue,
} from '../domain/store-types.js';

const STATUSES = ['SUBMITTED', 'ACCEPTED', 'REJECTED'] as const;
const DECISIONS = ['ACCEPTED', 'REJECTED'] as const;

export class AddMerchantDocumentDto {
  @ApiProperty({
    format: 'uuid',
    description: 'A finished MERCHANT_DOCUMENT upload by the same account',
  })
  @IsUUID()
  fileId!: string;
  @ApiProperty({ enum: TYPES }) @IsIn(TYPES) type!: MerchantDocumentTypeValue;
}

export class ReviewMerchantDocumentDto {
  @ApiProperty({ enum: DECISIONS }) @IsIn(DECISIONS) decision!: (typeof DECISIONS)[number];
  @ApiProperty({ description: 'Shown to the merchant owners' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class WithdrawMerchantDocumentDto {
  @ApiProperty({ description: 'Shown to the merchant owners' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class MerchantDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty({ enum: TYPES }) type!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ type: String, nullable: true }) fileName!: string | null;
  @ApiProperty() contentType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty({ type: String, nullable: true }) reviewReason!: string | null;
  @ApiProperty({ type: Date, nullable: true }) reviewedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

export class WithdrawnMerchantDocumentDto extends MerchantDocumentDto {
  @ApiProperty({ description: 'Open branches paused because the document is now missing' })
  pausedBranches!: number;
}

export class MerchantDocumentLinkDto {
  @ApiProperty({ description: 'Valid until expiresAt (5 minutes)' }) url!: string;
  @ApiProperty() expiresAt!: Date;
}
