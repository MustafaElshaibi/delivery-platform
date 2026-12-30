import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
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
import { OFFICE_CASH_STATUSES, OFFICE_CASH_TYPES } from '../domain/office-cash.js';

const AMOUNT = /^[1-9][0-9]{0,14}$/;
/** A count or a bank figure may be zero. */
const AMOUNT_OR_ZERO = /^(0|[1-9][0-9]{0,14})$/;
const RESOLUTIONS = ['LOSS', 'EMPLOYEE_DEBT'] as const;
const DIRECTIONS = ['OUT', 'IN'] as const;
const PLACES = ['OFFICE', 'BANK'] as const;
const MAX_PAGE = 100;

export class OfficeCashMarketQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
}

export class OfficeCashRecordsQuery extends OfficeCashMarketQuery {
  @ApiPropertyOptional({ enum: OFFICE_CASH_TYPES })
  @IsOptional()
  @IsIn(OFFICE_CASH_TYPES)
  type?: (typeof OFFICE_CASH_TYPES)[number];

  @ApiPropertyOptional({ enum: OFFICE_CASH_STATUSES })
  @IsOptional()
  @IsIn(OFFICE_CASH_STATUSES)
  status?: (typeof OFFICE_CASH_STATUSES)[number];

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

export class ProposeOfficeCashDto {
  @ApiProperty({ enum: OFFICE_CASH_TYPES })
  @IsIn(OFFICE_CASH_TYPES)
  type!: (typeof OFFICE_CASH_TYPES)[number];

  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;

  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @Length(3, 500) reason!: string;

  @ApiPropertyOptional({ description: 'Whole minor units, at most 15 digits' })
  @IsOptional()
  @IsString()
  @Matches(AMOUNT)
  amountMinor?: string;

  @ApiPropertyOptional({ description: 'OFFICE_COUNT: the cash counted, zero allowed' })
  @IsOptional()
  @IsString()
  @Matches(AMOUNT_OR_ZERO)
  countedMinor?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The record a review or release completes' })
  @IsOptional()
  @IsUUID()
  parentId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'SHORTAGE_PAYMENT: the cash difference' })
  @IsOptional()
  @IsUUID()
  discrepancyId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'DEBT_REPAYMENT and EXTRA_CASH' })
  @IsOptional()
  @IsUUID()
  courierId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'EMPLOYEE_DEBT: the staff account' })
  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @ApiPropertyOptional({ enum: RESOLUTIONS })
  @IsOptional()
  @IsIn(RESOLUTIONS)
  resolution?: (typeof RESOLUTIONS)[number];

  @ApiPropertyOptional({ enum: DIRECTIONS, description: 'COMPANY_TRANSFER: to or from the books' })
  @IsOptional()
  @IsIn(DIRECTIONS)
  direction?: (typeof DIRECTIONS)[number];

  @ApiPropertyOptional({ enum: PLACES })
  @IsOptional()
  @IsIn(PLACES)
  moneyPlace?: (typeof PLACES)[number];

  @ApiPropertyOptional({ minLength: 3, maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(3, 100)
  bankReference?: string;

  @ApiPropertyOptional({ minLength: 3, maxLength: 200, description: 'Who the money is paid to' })
  @IsOptional()
  @IsString()
  @Length(3, 200)
  beneficiary?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A finished private evidence upload by the same account',
  })
  @IsOptional()
  @IsUUID()
  evidenceFileId?: string;
}

export class ConfirmOfficeCashDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;

  @ApiPropertyOptional({ description: 'BANK_DEPOSIT: what the bank counted' })
  @IsOptional()
  @IsString()
  @Matches(AMOUNT_OR_ZERO)
  bankReceivedMinor?: string;

  @ApiPropertyOptional({ description: 'BANK_DEPOSIT: what came back to the office' })
  @IsOptional()
  @IsString()
  @Matches(AMOUNT_OR_ZERO)
  returnedMinor?: string;

  @ApiPropertyOptional({ minLength: 3, maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(3, 100)
  bankReference?: string;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() evidenceFileId?: string;
}

export class RejectOfficeCashDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @Length(3, 500) reason!: string;
}

export class OfficeCashRecordDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: OFFICE_CASH_TYPES }) type!: string;
  @ApiProperty({ enum: OFFICE_CASH_STATUSES }) status!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) parentId!: string | null;
  @ApiProperty({ type: String, nullable: true, enum: OFFICE_CASH_TYPES })
  parentType!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) discrepancyId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) courierId!: string | null;
  @ApiProperty({ type: String, nullable: true }) courierName!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) employeeId!: string | null;
  @ApiProperty({ type: String, nullable: true }) employeeName!: string | null;
  @ApiProperty({ type: String, nullable: true }) countedMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) bookMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolution!: string | null;
  @ApiProperty({ type: String, nullable: true }) direction!: string | null;
  @ApiProperty({ type: String, nullable: true }) moneyPlace!: string | null;
  @ApiProperty({ type: String, nullable: true }) bankName!: string | null;
  @ApiProperty({ type: String, nullable: true }) bankReference!: string | null;
  @ApiProperty({ type: String, nullable: true }) bankReceivedMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) returnedMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) beneficiary!: string | null;
  @ApiProperty() reason!: string;
  @ApiProperty() hasEvidence!: boolean;
  @ApiProperty() hasDecisionEvidence!: boolean;
  @ApiProperty() reversed!: boolean;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) decidedBy!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) decidedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) rejectReason!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class OfficeCashRecordPageDto {
  @ApiProperty({ type: [OfficeCashRecordDto] }) items!: OfficeCashRecordDto[];
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) nextCursor!: string | null;
}

export class OfficeCashFlowsDto {
  @ApiProperty() bankDeposits!: boolean;
  @ApiProperty() officeCounts!: boolean;
  @ApiProperty() debtRepayments!: boolean;
  @ApiProperty() shortagePayments!: boolean;
  @ApiProperty() extraCash!: boolean;
  @ApiProperty() companyTransfers!: boolean;
  @ApiProperty() bankCharges!: boolean;
}

export class OfficeCashBalancesDto {
  @ApiProperty() platformCash!: string;
  @ApiProperty() cashInTransit!: string;
  @ApiProperty() bankClearing!: string;
  @ApiProperty() officeCashSuspense!: string;
  @ApiProperty() overageHeld!: string;
  @ApiProperty() extraCashHeld!: string;
  @ApiProperty() employeeReceivable!: string;
}

export class CompanyTransferLimitDto {
  @ApiProperty({ description: 'The most that may move to the company books now' })
  limitMinor!: string;
  @ApiProperty({ description: 'Office cash plus the bank' }) moneyMinor!: string;
  @ApiProperty({ description: 'Every liability, party by party' }) owedMinor!: string;
  @ApiProperty({ description: 'Revenue minus expense' }) resultMinor!: string;
  @ApiProperty() transferredOutMinor!: string;
  @ApiProperty({ description: 'Receivables and suspense: not there' }) notThereMinor!: string;
}

export class OfficeShortageDto {
  @ApiProperty({ format: 'uuid' }) recordId!: string;
  @ApiProperty({ enum: OFFICE_CASH_TYPES }) type!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class OfficeHeldMoneyDto {
  @ApiProperty({ format: 'uuid' }) recordId!: string;
  @ApiProperty({ enum: OFFICE_CASH_TYPES }) type!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) courierId!: string | null;
  @ApiProperty({ type: String, nullable: true }) courierName!: string | null;
  @ApiProperty() remainingMinor!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class OfficeCourierShortageDto {
  @ApiProperty({ format: 'uuid' }) discrepancyId!: string;
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty({ type: String, nullable: true }) courierName!: string | null;
  @ApiProperty() remainingMinor!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class OfficeCashOverviewDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: OfficeCashFlowsDto }) enabled!: OfficeCashFlowsDto;
  @ApiProperty({ type: String, nullable: true }) bankName!: string | null;
  @ApiProperty({ description: 'False in production until an accountant confirms the rules' })
  approvedForThisEnvironment!: boolean;
  @ApiProperty({ type: OfficeCashBalancesDto }) balances!: OfficeCashBalancesDto;
  @ApiProperty({ type: CompanyTransferLimitDto }) transferLimit!: CompanyTransferLimitDto;
  @ApiProperty({ type: [OfficeShortageDto] }) shortages!: OfficeShortageDto[];
  @ApiProperty({ type: [OfficeHeldMoneyDto] }) held!: OfficeHeldMoneyDto[];
  @ApiProperty({ type: [OfficeCourierShortageDto] }) courierShortages!: OfficeCourierShortageDto[];
}

export class OfficeCashEvidenceQuery {
  @ApiPropertyOptional({ enum: ['PROPOSAL', 'DECISION'] })
  @IsOptional()
  @IsIn(['PROPOSAL', 'DECISION'])
  which?: 'PROPOSAL' | 'DECISION';
}

export class OfficeCashEvidenceLinkDto {
  @ApiProperty() url!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}
