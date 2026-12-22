import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsUUID } from 'class-validator';

const MINOR = { description: 'Minor units as a decimal string' } as const;
const CHECKS = ['SETTLED', 'FEE', 'RETURNED', 'COLLECTION'];

export class InFlightQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
}
export class PayoutReportQuery extends InFlightQuery {
  @ApiProperty({ format: 'date-time', description: 'Inclusive start' })
  @IsDateString()
  from!: string;
  @ApiProperty({ format: 'date-time', description: 'Inclusive end' }) @IsDateString() to!: string;
}

class ScopeDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() exponent!: number;
}
export class ReturnedGroupDto {
  @ApiProperty({ enum: ['MERCHANT', 'COURIER_EARNINGS'] }) stream!: string;
  @ApiProperty({ enum: ['MERCHANT', 'COURIER'] }) partyType!: string;
  @ApiProperty() method!: string;
  @ApiProperty() count!: number;
  @ApiProperty(MINOR) amountMinor!: string;
}
export class SettledGroupDto extends ReturnedGroupDto {
  @ApiProperty({ description: 'Fees posted in the period' }) feeMinor!: string;
}
export class CollectionGroupDto {
  @ApiProperty() channel!: string;
  @ApiProperty() count!: number;
  @ApiProperty(MINOR) amountMinor!: string;
}
export class LedgerCheckDto {
  @ApiProperty({ enum: CHECKS }) check!: string;
  @ApiProperty() kind!: string;
  @ApiProperty() reversal!: boolean;
  @ApiProperty(MINOR) reportMinor!: string;
  @ApiProperty(MINOR) ledgerMinor!: string;
  @ApiProperty() matches!: boolean;
}
export class ReportDifferenceDto {
  @ApiProperty({ enum: CHECKS }) check!: string;
  @ApiProperty({ enum: ['NO_RECORD', 'NO_POSTING', 'AMOUNT_DIFFERS'] }) result!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) recordId!: string | null;
  @ApiProperty({ format: 'uuid' }) ledgerTransactionId!: string;
  @ApiProperty({ type: String, nullable: true }) reportMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) ledgerMinor!: string | null;
}
export class PayoutReportDto extends ScopeDto {
  @ApiProperty({ format: 'date-time' }) from!: string;
  @ApiProperty({ format: 'date-time' }) to!: string;
  @ApiProperty({ type: [SettledGroupDto] }) settled!: SettledGroupDto[];
  @ApiProperty({ type: [ReturnedGroupDto] }) returned!: ReturnedGroupDto[];
  @ApiProperty({ type: [CollectionGroupDto] }) collections!: CollectionGroupDto[];
  @ApiProperty({ type: [LedgerCheckDto] }) ledgerCheck!: LedgerCheckDto[];
  @ApiProperty({ description: 'Every ledger check matches' }) matches!: boolean;
  @ApiProperty() differenceCount!: number;
  @ApiProperty({ type: [ReportDifferenceDto], description: 'At most 100' })
  differences!: ReportDifferenceDto[];
}

export class InFlightPayoutDto {
  @ApiProperty({ enum: ['PREPARED', 'APPROVED', 'PROCESSING', 'UNKNOWN'] }) status!: string;
  @ApiProperty() count!: number;
  @ApiProperty(MINOR) amountMinor!: string;
}
export class CountAmountDto {
  @ApiProperty() count!: number;
  @ApiProperty(MINOR) amountMinor!: string;
}
export class InFlightStatementsDto {
  @ApiProperty() pendingApprovalCount!: number;
  @ApiProperty({ type: CountAmountDto }) payable!: CountAmountDto;
  @ApiProperty({ type: CountAmountDto }) receivable!: CountAmountDto;
}
export class OpenCaseCountDto {
  @ApiProperty() kind!: string;
  @ApiProperty() count!: number;
  @ApiProperty() escalated!: number;
}
export class InFlightReportDto extends ScopeDto {
  @ApiProperty({ format: 'date-time' }) asOf!: string;
  @ApiProperty({ type: [InFlightPayoutDto] }) payouts!: InFlightPayoutDto[];
  @ApiProperty({ type: InFlightStatementsDto }) statements!: InFlightStatementsDto;
  @ApiProperty({ type: CountAmountDto, description: 'Recorded, not yet confirmed' })
  collections!: CountAmountDto;
  @ApiProperty({ type: [OpenCaseCountDto] }) cases!: OpenCaseCountDto[];
  @ApiProperty() escalatedCaseCount!: number;
}
