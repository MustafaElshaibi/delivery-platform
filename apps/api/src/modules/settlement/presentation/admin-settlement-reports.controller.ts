import { Controller, Get, Query, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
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

/** Finance's payout and fee reports (T-SETTLEMENT-005). Read-only. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/settlements/reports')
@RequirePermissions(Permission.SETTLEMENTS_READ)
export class AdminSettlementReportsController {
  constructor(
    private readonly reports: SettlementReportsService,
    private readonly audit: AuditLogService,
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
}
