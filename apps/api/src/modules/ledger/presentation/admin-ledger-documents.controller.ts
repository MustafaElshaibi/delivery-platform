import { Controller, Get, Param, ParseEnumPipe, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiPropertyOptional,
  ApiTags,
  IntersectionType,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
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
  REPORT_FILE_OK,
  REPORT_FILE_TYPES,
  ReportDocuments,
  ReportFileQuery,
  ReportLanguageQuery,
  ReportPreviewDto,
} from '../../reporting/reporting.public.js';
import {
  LEDGER_DOCUMENTS,
  type LedgerDocument,
  type LedgerDocumentInput,
  LedgerDocuments,
} from '../application/ledger-documents.service.js';
import { ScopeQuery } from './report-queries.js';

/** What a ledger report is asked. Which of these a report needs is said by its refusal (400). */
class LedgerQuestion extends ScopeQuery {
  @ApiPropertyOptional({ format: 'date-time', description: 'Period reports: inclusive start' })
  @IsOptional()
  @IsDateString()
  from?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Period reports: inclusive end' })
  @IsOptional()
  @IsDateString()
  to?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Reports at an instant' })
  @IsOptional()
  @IsDateString()
  asOf?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Account statement: this or `code`' })
  @IsOptional()
  @IsUUID()
  accountId?: string;
  @ApiPropertyOptional({ example: 'merchant_payable', description: 'With ownerId when owned' })
  @IsOptional()
  @Matches(/^[a-z_]{1,64}$/)
  code?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() ownerId?: string;
  @ApiPropertyOptional({ enum: ['MERCHANT', 'COURIER', 'CUSTOMER', 'EMPLOYEE'] })
  @IsOptional()
  @IsIn(['MERCHANT', 'COURIER', 'CUSTOMER', 'EMPLOYEE'])
  ownerType?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Merchant and courier statements' })
  @IsOptional()
  @IsUUID()
  partyId?: string;
  @ApiPropertyOptional({ description: 'Balances: zero balances too (default false)' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  includeZero?: boolean;
}
class LedgerPreviewQuery extends IntersectionType(LedgerQuestion, ReportLanguageQuery) {}
class LedgerFileQuery extends IntersectionType(LedgerQuestion, ReportFileQuery) {}

const date = (value: string | undefined) => (value ? new Date(value) : undefined);
const inputOf = (q: LedgerQuestion): LedgerDocumentInput => ({
  ...q,
  from: date(q.from),
  to: date(q.to),
  asOf: date(q.asOf),
});

const REPORT_PARAM = { name: 'report', enum: LEDGER_DOCUMENTS } as const;
const report = () => Param('report', new ParseEnumPipe(LEDGER_DOCUMENTS));

/** Ledger reports to look at, print and keep (T-SETTLEMENT-010). Read-only; every file is audited. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 422)
@Controller('admin/accounting/report-documents')
@RequirePermissions(Permission.ACCOUNTING_READ)
export class AdminLedgerDocumentsController {
  constructor(
    private readonly ledger: LedgerDocuments,
    private readonly documents: ReportDocuments,
  ) {}

  @Get(':report')
  @ApiParam(REPORT_PARAM)
  @ApiOperation({
    summary: 'A ledger report as it will be printed: its first lines, in its design',
  })
  @ApiEnvelopedResponse(ReportPreviewDto)
  preview(
    @report() name: LedgerDocument,
    @Query() q: LedgerPreviewQuery,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.documents.preview({
      report: name,
      language: q.language,
      principal,
      build: (lines) => this.ledger.build(name, inputOf(q), q.language, lines),
    });
  }

  @Get(':report/file')
  @RawResponse()
  @ApiParam(REPORT_PARAM)
  @ApiOperation({ summary: 'Audited: a whole ledger report as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  file(
    @report() name: LedgerDocument,
    @Query() q: LedgerFileQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    const { language, format, inline, ...question } = q;
    return this.documents.file({
      report: name,
      language,
      format,
      inline: inline ?? false,
      principal,
      context,
      build: (lines) => this.ledger.build(name, inputOf(q), language, lines),
      audit: {
        action: 'accounting.ledger_report_exported',
        resourceType: 'ledger',
        metadata: { ...question },
      },
    });
  }
}
