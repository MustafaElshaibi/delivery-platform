import { ApiProperty } from '@nestjs/swagger';

const MINOR = { description: 'Minor units as a decimal string' } as const;
const TYPES = ['ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE', 'EQUITY'];

class ReportScopeDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Currency exponent for formatting minor units' }) exponent!: number;
}
class PeriodReportDto extends ReportScopeDto {
  @ApiProperty({ format: 'date-time' }) from!: string;
  @ApiProperty({ format: 'date-time' }) to!: string;
}
class AccountInfoDto {
  @ApiProperty() code!: string;
  @ApiProperty({ type: String, nullable: true, enum: TYPES }) type!: string | null;
  @ApiProperty({ enum: ['PLATFORM', 'MERCHANT', 'COURIER', 'CUSTOMER'] }) ownerType!: string;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] }) normalSide!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
}

export class MovementKindDto {
  @ApiProperty({ description: 'Ledger transaction kind; of a reversal, the reversed kind' })
  kind!: string;
  @ApiProperty() reversal!: boolean;
  @ApiProperty(MINOR) debitMinor!: string;
  @ApiProperty(MINOR) creditMinor!: string;
  @ApiProperty() transactionCount!: number;
}
export class MovementAccountDto extends AccountInfoDto {
  @ApiProperty({ description: 'Before the period, on the normal side' }) openingMinor!: string;
  @ApiProperty(MINOR) periodDebitMinor!: string;
  @ApiProperty(MINOR) periodCreditMinor!: string;
  @ApiProperty({ description: 'At the period end, on the normal side' }) closingMinor!: string;
  @ApiProperty({ type: [MovementKindDto] }) kinds!: MovementKindDto[];
}
export class MovementsReportDto extends PeriodReportDto {
  @ApiProperty({ type: [MovementAccountDto] }) accounts!: MovementAccountDto[];
}

export class IncomeKindDto extends MovementKindDto {
  @ApiProperty({ description: 'On the normal side of the account; may be negative' })
  netMinor!: string;
}
export class IncomeLineDto extends AccountInfoDto {
  @ApiProperty({ description: 'On the normal side; may be negative' }) netMinor!: string;
  @ApiProperty({ type: [IncomeKindDto] }) kinds!: IncomeKindDto[];
}
export class IncomeCheckDto {
  @ApiProperty({ description: 'Net debit movement of every non revenue/expense account' })
  otherAccountsNetDebitMinor!: string;
  @ApiProperty({ description: 'True when it equals the result and nothing is unclassified' })
  balanced!: boolean;
}
export class UnclassifiedMovementDto {
  @ApiProperty() code!: string;
  @ApiProperty(MINOR) periodDebitMinor!: string;
  @ApiProperty(MINOR) periodCreditMinor!: string;
}
export class IncomeSummaryDto extends PeriodReportDto {
  @ApiProperty({ enum: ['DEVELOPMENT'] }) reviewStatus!: string;
  @ApiProperty({ type: [IncomeLineDto] }) lines!: IncomeLineDto[];
  @ApiProperty(MINOR) totalRevenueMinor!: string;
  @ApiProperty(MINOR) totalExpenseMinor!: string;
  @ApiProperty({ description: 'Revenue minus expense' }) operatingResultMinor!: string;
  @ApiProperty({ type: IncomeCheckDto }) check!: IncomeCheckDto;
  @ApiProperty({ type: [UnclassifiedMovementDto] }) unclassified!: UnclassifiedMovementDto[];
}

export class PositionAccountDto extends AccountInfoDto {
  @ApiProperty({ description: 'Net of all owners, on the normal side' }) balanceMinor!: string;
  @ApiProperty({ description: 'Absolute sum of the owners whose balance is on the other side' })
  contraMinor!: string;
  @ApiProperty() ownersWithBalance!: number;
}
export class UnclassifiedBalanceDto {
  @ApiProperty() code!: string;
  @ApiProperty({ description: 'Debit minus credit' }) netDebitMinor!: string;
}
export class FinancialPositionDto extends ReportScopeDto {
  @ApiProperty({ format: 'date-time' }) asOf!: string;
  @ApiProperty({ enum: ['DEVELOPMENT'] }) reviewStatus!: string;
  @ApiProperty({ type: [PositionAccountDto] }) accounts!: PositionAccountDto[];
  @ApiProperty(MINOR) totalAssetsMinor!: string;
  @ApiProperty(MINOR) totalLiabilitiesMinor!: string;
  @ApiProperty(MINOR) totalEquityMinor!: string;
  @ApiProperty({ description: 'Revenue minus expense up to the instant' })
  cumulativeResultMinor!: string;
  @ApiProperty({ description: 'Assets − liabilities − equity equals the result to date' })
  balanced!: boolean;
  @ApiProperty({ type: [UnclassifiedBalanceDto] }) unclassified!: UnclassifiedBalanceDto[];
}
