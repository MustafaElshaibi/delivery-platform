import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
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
import { FinanceReportsService } from '../application/finance-reports.service.js';
import { auditedLedgerCsv } from './audited-ledger-csv.js';
import {
  FinancialPositionDto,
  IncomeSummaryDto,
  MovementsReportDto,
} from './finance-reports.dto.js';
import { AsOfQuery, CSV_OK, RangeQuery } from './report-queries.js';

const range = (q: RangeQuery) => ({ ...q, from: new Date(q.from), to: new Date(q.to) });
const at = (q: AsOfQuery) => ({ ...q, asOf: new Date(q.asOf) });

/** Finance reports (T-SETTLEMENT-005). Read-only; development posting rules. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/accounting/ledger-reports')
@RequirePermissions(Permission.ACCOUNTING_READ)
export class AdminFinanceReportsController {
  constructor(
    private readonly reports: FinanceReportsService,
    private readonly audit: AuditLogService,
  ) {}

  @Get('movements')
  @ApiOperation({
    summary: 'Opening, movements by transaction kind and closing of every account code',
  })
  @ApiEnvelopedResponse(MovementsReportDto)
  movements(@Query() q: RangeQuery) {
    return this.reports.movements(range(q));
  }

  @Get('movements.csv')
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of the movements report' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  movementsCsv(
    @Query() q: RangeQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return auditedLedgerCsv(this.audit, {
      report: 'movements',
      filename: 'movements.csv',
      params: { ...q },
      source: this.reports.movementsCsv(range(q)),
      principal,
      context,
    });
  }

  @Get('income-summary')
  @ApiOperation({ summary: 'Revenue, expense and operating result of a period' })
  @ApiEnvelopedResponse(IncomeSummaryDto)
  incomeSummary(@Query() q: RangeQuery) {
    return this.reports.incomeSummary(range(q));
  }

  @Get('income-summary.csv')
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of the income summary' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  incomeSummaryCsv(
    @Query() q: RangeQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return auditedLedgerCsv(this.audit, {
      report: 'income-summary',
      filename: 'income-summary.csv',
      params: { ...q },
      source: this.reports.incomeSummaryCsv(range(q)),
      principal,
      context,
    });
  }

  @Get('financial-position')
  @ApiOperation({ summary: 'Assets, liabilities and equity by account code at an instant' })
  @ApiEnvelopedResponse(FinancialPositionDto)
  financialPosition(@Query() q: AsOfQuery) {
    return this.reports.financialPosition(at(q));
  }

  @Get('financial-position.csv')
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of the financial position' })
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_OK)
  financialPositionCsv(
    @Query() q: AsOfQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return auditedLedgerCsv(this.audit, {
      report: 'financial-position',
      filename: 'financial-position.csv',
      params: { ...q },
      source: this.reports.financialPositionCsv(at(q)),
      principal,
      context,
    });
  }
}
