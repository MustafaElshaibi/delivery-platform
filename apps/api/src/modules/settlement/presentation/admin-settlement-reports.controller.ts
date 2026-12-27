import { Controller, Get, Query, StreamableFile } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  IntersectionType,
} from '@nestjs/swagger';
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
  REPORT_FILE_OK,
  REPORT_FILE_TYPES,
  ReportDocuments,
  ReportFileQuery,
  ReportLanguageQuery,
  ReportPreviewDto,
} from '../../reporting/reporting.public.js';
import { SettlementDocuments } from '../application/settlement-documents.service.js';
import { SettlementReportsService } from '../application/settlement-reports.service.js';
import {
  InFlightQuery,
  InFlightReportDto,
  PayoutReportDto,
  PayoutReportQuery,
} from './settlement-report.dto.js';

const period = (q: PayoutReportQuery) => ({
  marketId: q.marketId,
  from: new Date(q.from),
  to: new Date(q.to),
});

class PayoutPreviewQuery extends IntersectionType(PayoutReportQuery, ReportLanguageQuery) {}
class PayoutFileQuery extends IntersectionType(PayoutReportQuery, ReportFileQuery) {}
class InFlightPreviewQuery extends IntersectionType(InFlightQuery, ReportLanguageQuery) {}
class InFlightFileQuery extends IntersectionType(InFlightQuery, ReportFileQuery) {}

/** Finance's payout and fee reports (T-SETTLEMENT-005). Read-only. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/settlements/reports')
@RequirePermissions(Permission.SETTLEMENTS_READ)
export class AdminSettlementReportsController {
  constructor(
    private readonly reports: SettlementReportsService,
    private readonly audit: AuditLogService,
    private readonly content: SettlementDocuments,
    private readonly documents: ReportDocuments,
  ) {}

  @Get('payouts')
  @ApiOperation({
    summary: 'Payouts, fees, returns and collections of a period, checked against the ledger',
  })
  @ApiEnvelopedResponse(PayoutReportDto)
  payouts(@Query() q: PayoutReportQuery) {
    return this.reports.payouts(period(q));
  }

  @Get('payouts.csv')
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV: one row per payout or collection event of the period' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV stream', schema: { type: 'string', format: 'binary' } })
  async payoutsCsv(
    @Query() q: PayoutReportQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    const rows = await this.reports.payoutsCsv(period(q));
    await this.audit.record({
      actorType: 'USER',
      actorId: principal.userId,
      action: 'settlement.report_exported',
      resourceType: 'settlement_report',
      requestId: context.requestId ?? undefined,
      metadata: { report: 'payouts', marketId: q.marketId, from: q.from, to: q.to },
    });
    return new StreamableFile(Readable.from(rows), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="payout-report.csv"',
    });
  }

  @Get('in-flight')
  @ApiOperation({ summary: 'Snapshot of payouts, statements, collections and cases still open' })
  @ApiEnvelopedResponse(InFlightReportDto)
  inFlight(@Query() q: InFlightQuery) {
    return this.reports.inFlight(q.marketId);
  }

  @Get('payouts/document')
  @ApiOperation({ summary: 'The payout report as it will be printed, in its design' })
  @ApiEnvelopedResponse(ReportPreviewDto)
  payoutsPreview(@Query() q: PayoutPreviewQuery, @CurrentPrincipal() principal: Principal) {
    return this.documents.preview({
      report: 'payouts',
      language: q.language,
      principal,
      build: (lines) => this.content.payouts(period(q), q.language, lines),
    });
  }

  @Get('payouts/document/file')
  @RawResponse()
  @ApiOperation({ summary: 'Audited: the payout report as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  payoutsFile(
    @Query() q: PayoutFileQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.documents.file({
      report: 'payouts',
      ...fileOptions(q),
      principal,
      context,
      build: (lines) => this.content.payouts(period(q), q.language, lines),
      audit: exported({ marketId: q.marketId, from: q.from, to: q.to }),
    });
  }

  @Get('in-flight/document')
  @ApiOperation({ summary: 'What is still on its way, as it will be printed, in its design' })
  @ApiEnvelopedResponse(ReportPreviewDto)
  inFlightPreview(@Query() q: InFlightPreviewQuery, @CurrentPrincipal() principal: Principal) {
    return this.documents.preview({
      report: 'in-flight',
      language: q.language,
      principal,
      build: () => this.content.inFlight(q.marketId, q.language),
    });
  }

  @Get('in-flight/document/file')
  @RawResponse()
  @ApiOperation({ summary: 'Audited: what is still on its way, as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  inFlightFile(
    @Query() q: InFlightFileQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.documents.file({
      report: 'in-flight',
      ...fileOptions(q),
      principal,
      context,
      build: () => this.content.inFlight(q.marketId, q.language),
      audit: exported({ marketId: q.marketId }),
    });
  }
}

const fileOptions = (q: ReportFileQuery) => ({
  language: q.language,
  format: q.format,
  inline: q.inline ?? false,
});
const exported = (metadata: Record<string, string>) => ({
  action: 'settlement.report_exported',
  resourceType: 'settlement_report',
  metadata,
});
