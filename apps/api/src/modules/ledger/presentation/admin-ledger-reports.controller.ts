import {
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Readable } from 'node:stream';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { RawResponse } from '../../../platform/http/envelope.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import {
  type BalanceReportKind,
  LedgerReportsService,
  type PartyType,
} from '../application/ledger-reports.service.js';
import { MAX_PAGE_SIZE } from '../domain/ledger-report-params.js';

class ScopeQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiPropertyOptional({
    example: 'YER',
    description: 'A market has one currency; when given it must match.',
  })
  @IsOptional()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;
}
class RangeQuery extends ScopeQuery {
  @ApiProperty({ format: 'date-time', description: 'Inclusive start' })
  @IsDateString()
  from!: string;
  @ApiProperty({ format: 'date-time', description: 'Inclusive end' }) @IsDateString() to!: string;
}
class AccountRefQuery extends RangeQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'Either accountId or code' })
  @IsOptional()
  @IsUUID()
  accountId?: string;
  @ApiPropertyOptional({ example: 'merchant_payable', description: 'Chart code (with ownerId)' })
  @IsOptional()
  @Matches(/^[a-z_]{1,64}$/)
  code?: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Owner of a code; omit for platform accounts',
  })
  @IsOptional()
  @IsUUID()
  ownerId?: string;
}
class AccountStatementQuery extends AccountRefQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(512) cursor?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}
class SuspenseQuery extends RangeQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(512) cursor?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}
class BalanceQuery extends ScopeQuery {
  @ApiProperty({ format: 'date-time', description: 'Inclusive cutoff' })
  @IsDateString()
  asOf!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() ownerId?: string;
  @ApiPropertyOptional({ enum: ['MERCHANT', 'COURIER', 'CUSTOMER'] })
  @IsOptional()
  @IsIn(['MERCHANT', 'COURIER', 'CUSTOMER'])
  ownerType?: string;
  @ApiPropertyOptional({ description: 'Include zero balances (default false)' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  includeZero?: boolean;
}
class PagedBalanceQuery extends BalanceQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(512) cursor?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

class LedgerAccountRefDto {
  @ApiProperty({ format: 'uuid' }) accountId!: string;
  @ApiProperty() code!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty({ nullable: true, type: String }) type!: string | null;
  @ApiProperty() ownerType!: string;
  @ApiProperty({ nullable: true, type: String }) ownerId!: string | null;
  @ApiProperty() normalSide!: string;
}
class AccountSummaryDto extends LedgerAccountRefDto {
  @ApiProperty({ description: 'Minor units on the normal side, before the range' })
  openingMinor!: string;
  @ApiProperty() periodDebitMinor!: string;
  @ApiProperty() periodCreditMinor!: string;
  @ApiProperty({ description: 'Equals the trial balance of the account at the range end' })
  closingMinor!: string;
  @ApiProperty({ description: 'Closing debit minus credit; positive: owner owes the platform' })
  closingNetDebitMinor!: string;
}
class EntryLineDto {
  @ApiProperty({ format: 'uuid' }) entryId!: string;
  @ApiProperty({ format: 'uuid' }) accountId!: string;
  @ApiProperty() accountCode!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty() kind!: string;
  @ApiProperty() sourceType!: string;
  @ApiProperty() sourceId!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] }) direction!: string;
  @ApiProperty() debitMinor!: string;
  @ApiProperty() creditMinor!: string;
  @ApiProperty({ description: 'Account balance on its normal side after this entry' })
  runningBalanceMinor!: string;
}
class ReportHeader {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Currency exponent for formatting minor units' }) exponent!: number;
  @ApiProperty({ format: 'date-time' }) from!: string;
  @ApiProperty({ format: 'date-time' }) to!: string;
}
class AccountStatementResponse extends ReportHeader {
  @ApiProperty({ type: AccountSummaryDto }) account!: AccountSummaryDto;
  @ApiProperty({ type: [EntryLineDto] }) entries!: EntryLineDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
}
class PartyStatementResponse extends ReportHeader {
  @ApiProperty({ enum: ['MERCHANT', 'COURIER'] }) ownerType!: string;
  @ApiProperty({ format: 'uuid' }) ownerId!: string;
  @ApiProperty({ type: [AccountSummaryDto] }) accounts!: AccountSummaryDto[];
  @ApiProperty({ description: 'Positive: the party owes the platform; negative: platform owes it' })
  netPositionMinor!: string;
}
class SuspenseResponse extends ReportHeader {
  @ApiProperty({ type: [AccountSummaryDto] }) accounts!: AccountSummaryDto[];
  @ApiProperty({ type: [EntryLineDto] }) entries!: EntryLineDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
}
class BalanceItemDto extends LedgerAccountRefDto {
  @ApiProperty() debitMinor!: string;
  @ApiProperty() creditMinor!: string;
  @ApiProperty({ description: 'Balance on the account normal side' }) balanceMinor!: string;
}
class BalanceReportResponse {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() exponent!: number;
  @ApiProperty({ format: 'date-time' }) asOf!: string;
  @ApiProperty({ type: [BalanceItemDto] }) items!: BalanceItemDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty({ description: 'Rows matching the filter, not only this page' }) totalCount!: number;
  @ApiProperty() totalDebitMinor!: string;
  @ApiProperty() totalCreditMinor!: string;
  @ApiProperty({ description: 'Sum of normal-side balances over the whole filter' })
  totalBalanceMinor!: string;
}

const BALANCE_KINDS: BalanceReportKind[] = ['custody', 'receivables', 'payables'];
const CSV_OK = { description: 'CSV stream', schema: { type: 'string', format: 'binary' } } as const;

@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 422)
@Controller('admin/accounting/ledger-reports')
export class AdminLedgerReportsController {
  constructor(
    private readonly reports: LedgerReportsService,
    private readonly audit: AuditLogService,
  ) {}

  private async csv(
    report: string,
    filename: string,
    params: Record<string, string | boolean | undefined>,
    source: Promise<AsyncGenerator<string>>,
    principal: Principal,
    context: RequestContext,
  ) {
    // Validation happens while the generator is prepared, before anything is audited or streamed.
    const rows = await source;
    await this.audit.record({
      actorType: 'USER',
      actorId: principal.userId,
      action: 'accounting.ledger_report_exported',
      resourceType: 'ledger',
      requestId: context.requestId,
      metadata: { report, ...params },
    });
    return new StreamableFile(Readable.from(rows), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${filename}"`,
    });
  }

  @Get('account-statement')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({ summary: 'Account statement: opening, entries with running balance, closing' })
  @ApiEnvelopedResponse(AccountStatementResponse)
  accountStatement(@Query() q: AccountStatementQuery) {
    return this.reports.accountStatement({
      ...q,
      from: new Date(q.from),
      to: new Date(q.to),
    });
  }

  @Get('account-statement.csv')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of an account statement' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  accountStatementCsv(
    @Query() q: AccountRefQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.csv(
      'account-statement',
      'account-statement.csv',
      { ...q },
      this.reports.accountStatementCsv({ ...q, from: new Date(q.from), to: new Date(q.to) }),
      principal,
      context,
    );
  }

  @Get('merchants/:merchantId/statement')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({ summary: 'Merchant statement: every merchant ledger account and net position' })
  @ApiEnvelopedResponse(PartyStatementResponse)
  merchantStatement(
    @Param('merchantId', ParseUUIDPipe) merchantId: string,
    @Query() q: RangeQuery,
  ) {
    return this.reports.partyStatement('MERCHANT', merchantId, {
      ...q,
      from: new Date(q.from),
      to: new Date(q.to),
    });
  }

  @Get('merchants/:merchantId/statement.csv')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of a merchant statement' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  merchantStatementCsv(
    @Param('merchantId', ParseUUIDPipe) merchantId: string,
    @Query() q: RangeQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.partyCsv('MERCHANT', merchantId, q, principal, context);
  }

  @Get('couriers/:courierId/statement')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({ summary: 'Courier statement: every courier ledger account and net position' })
  @ApiEnvelopedResponse(PartyStatementResponse)
  courierStatement(@Param('courierId', ParseUUIDPipe) courierId: string, @Query() q: RangeQuery) {
    return this.reports.partyStatement('COURIER', courierId, {
      ...q,
      from: new Date(q.from),
      to: new Date(q.to),
    });
  }

  @Get('couriers/:courierId/statement.csv')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of a courier statement' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  courierStatementCsv(
    @Param('courierId', ParseUUIDPipe) courierId: string,
    @Query() q: RangeQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.partyCsv('COURIER', courierId, q, principal, context);
  }

  private partyCsv(
    type: PartyType,
    ownerId: string,
    q: RangeQuery,
    principal: Principal,
    context: RequestContext,
  ) {
    return this.csv(
      `${type.toLowerCase()}-statement`,
      `${type.toLowerCase()}-statement.csv`,
      { ...q, ownerId },
      this.reports.partyStatementCsv(type, ownerId, {
        ...q,
        from: new Date(q.from),
        to: new Date(q.to),
      }),
      principal,
      context,
    );
  }

  @Get('balances/:kind')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({
    summary: 'Courier cash custody, receivables or payables by counterparty as of a date',
  })
  @ApiEnvelopedResponse(BalanceReportResponse)
  balances(
    @Param('kind', new ParseEnumPipe(BALANCE_KINDS)) kind: BalanceReportKind,
    @Query() q: PagedBalanceQuery,
  ) {
    return this.reports.balances(kind, { ...q, asOf: new Date(q.asOf) });
  }

  @Get('balances/:kind/export.csv')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of a balances report' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  balancesCsv(
    @Param('kind', new ParseEnumPipe(BALANCE_KINDS)) kind: BalanceReportKind,
    @Query() q: BalanceQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.csv(
      kind,
      `${kind}.csv`,
      { ...q },
      this.reports.balancesCsv(kind, { ...q, asOf: new Date(q.asOf) }),
      principal,
      context,
    );
  }

  @Get('suspense')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({
    summary: 'Suspense and cash discrepancy accounts with their entries in a period',
  })
  @ApiEnvelopedResponse(SuspenseResponse)
  suspense(@Query() q: SuspenseQuery) {
    return this.reports.suspense({ ...q, from: new Date(q.from), to: new Date(q.to) });
  }

  @Get('suspense.csv')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of the suspense report' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  suspenseCsv(
    @Query() q: RangeQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.csv(
      'suspense',
      'suspense.csv',
      { ...q },
      this.reports.suspenseCsv({ ...q, from: new Date(q.from), to: new Date(q.to) }),
      principal,
      context,
    );
  }
}
