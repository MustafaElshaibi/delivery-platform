import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { MAX_PAGE } from '../application/settlement-read.service.js';
import { STATEMENT_STATUSES, STREAMS } from '../domain/statement.js';

export class PageQuery {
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
}

export class RunsQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ enum: STREAMS }) @IsOptional() @IsIn(STREAMS) stream?: string;
}

export class StatementsQuery extends RunsQuery {
  @ApiPropertyOptional({ enum: STATEMENT_STATUSES })
  @IsOptional()
  @IsIn(STATEMENT_STATUSES)
  status?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Merchant id or courier user id' })
  @IsOptional()
  @IsUUID()
  partyId?: string;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() runId?: string;
}

export class LinesQuery {
  @ApiPropertyOptional({ minimum: 0, description: 'The nextAfterLine of the previous page' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  afterLine?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  limit?: number;
}

export class CreateRunDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiProperty({ enum: STREAMS }) @IsIn(STREAMS) stream!: (typeof STREAMS)[number];
  @ApiProperty({
    format: 'date-time',
    description: 'Entries up to this instant (inclusive) are claimed; not later than now',
  })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/(Z|[+-][0-9]{2}:[0-9]{2})$/, { message: 'cutoffAt needs a time zone offset' })
  cutoffAt!: string;
}

/** An action is bound to the version and content hash the caller read. */
export class StatementActionDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2_147_483_647) expectedVersion!: number;

  @ApiProperty({ description: 'The contentHash of the statement' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  expectedHash!: string;
}

export class StatementReasonDto extends StatementActionDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class SettlementRunDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ enum: STREAMS }) stream!: string;
  @ApiProperty({ format: 'date-time' }) cutoffAt!: string;
  @ApiProperty({ enum: ['SCHEDULED', 'MANUAL'] }) trigger!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) requestedBy!: string | null;
  @ApiProperty({ enum: ['PENDING', 'BUILDING', 'DONE', 'FAILED'] }) status!: string;
  @ApiProperty() statementCount!: number;
  @ApiProperty({ type: [String], description: 'Parties skipped because they have an open draft' })
  skippedPartyIds!: string[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class SettlementRunPageDto {
  @ApiProperty({ type: [SettlementRunDto] }) items!: SettlementRunDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
}

/** A statement as its party sees it. All amounts are decimal strings of minor units. */
export class PartyStatementDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: STREAMS }) stream!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Currency exponent for formatting minor units' }) exponent!: number;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'Null for the first statement of a party',
  })
  periodStart!: string | null;
  @ApiProperty({ format: 'date-time' }) periodEnd!: string;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'Not paid before this instant (D-074l); null when the market has no waiting time',
  })
  payableFrom!: string | null;
  @ApiProperty({ enum: STATEMENT_STATUSES }) status!: string;
  @ApiProperty() broughtForwardMinor!: string;
  @ApiProperty() periodNetMinor!: string;
  @ApiProperty({ description: 'Signed: positive = the platform owes the party' })
  netMinor!: string;
  @ApiProperty() payableMinor!: string;
  @ApiProperty() receivableMinor!: string;
  @ApiProperty() paidMinor!: string;
  @ApiProperty() collectedMinor!: string;
  @ApiProperty() lineCount!: number;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) approvedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class StatementDto extends PartyStatementDto {
  @ApiProperty({ format: 'uuid' }) runId!: string;
  @ApiProperty({ enum: ['MERCHANT', 'COURIER'] }) partyType!: string;
  @ApiProperty({ format: 'uuid' }) partyId!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Display name of the party; null when unknown',
  })
  partyName!: string | null;
  @ApiProperty() reservedMinor!: string;
  @ApiProperty({ description: 'SHA-256 over the statement lines' }) contentHash!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) submittedBy!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) submittedAt!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) approvedBy!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  carriedToStatementId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) voidedBy!: string | null;
  @ApiProperty({ nullable: true, type: String }) voidReason!: string | null;
  @ApiProperty({ nullable: true, type: String }) returnedReason!: string | null;
}

export class StatementLineDto {
  @ApiProperty() lineNo!: number;
  @ApiProperty({ enum: ['ENTRY', 'BROUGHT_FORWARD'] }) lineType!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) ledgerEntryId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  ledgerTransactionId!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) occurredAt!: string | null;
  @ApiProperty({ description: 'Happened before this period; an earlier statement did not see it' })
  postedBeforePeriod!: boolean;
  @ApiProperty({ nullable: true, type: String }) kind!: string | null;
  @ApiProperty({ nullable: true, type: String }) sourceType!: string | null;
  @ApiProperty({ nullable: true, type: String }) sourceId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) orderId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '48213907' }) orderNumber!: string | null;
  @ApiProperty() accountCode!: string;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] }) side!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ description: 'Signed effect on the party' }) effectMinor!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  carriedFromStatementId!: string | null;
}

export class StatementPageDto {
  @ApiProperty({ type: [StatementDto] }) items!: StatementDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
}
export class PartyStatementPageDto {
  @ApiProperty({ type: [PartyStatementDto] }) items!: PartyStatementDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
}
export class StatementLinePageDto {
  @ApiProperty({ type: [StatementLineDto] }) lines!: StatementLineDto[];
  @ApiProperty({ nullable: true, type: Number }) nextAfterLine!: number | null;
}
export class PartyStatementDetailDto extends StatementLinePageDto {
  @ApiProperty({ type: PartyStatementDto }) statement!: PartyStatementDto;
}
