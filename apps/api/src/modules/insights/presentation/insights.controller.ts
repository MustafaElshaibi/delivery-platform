import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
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
  ReportPreviewDto,
} from '../../reporting/reporting.public.js';
import { InsightsDocuments } from '../application/insights-documents.service.js';
import { InsightsService } from '../application/insights.service.js';
import {
  InsightsDeliveryDto,
  InsightsFileQueryDto,
  InsightsPreviewQueryDto,
  InsightsQueryDto,
  InsightsSalesDto,
} from './insights.dto.js';

/** How a market does, for staff (T-WEB-020). Read only; no customer is named. */
@ApiTags('admin-insights')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/insights')
@RequirePermissions(Permission.INSIGHTS_READ)
export class InsightsController {
  constructor(
    private readonly insights: InsightsService,
    private readonly content: InsightsDocuments,
    private readonly documents: ReportDocuments,
  ) {}

  @Get('sales')
  @ApiOperation({
    summary: 'Sales, orders, stores, products and customers of a period, beside the one before',
  })
  @ApiEnvelopedResponse(InsightsSalesDto)
  sales(@Query() query: InsightsQueryDto) {
    return this.insights.salesOf(query);
  }

  @Get('delivery')
  @ApiOperation({ summary: 'Delivery times and couriers of a period, beside the one before' })
  @ApiEnvelopedResponse(InsightsDeliveryDto)
  delivery(@CurrentPrincipal() principal: Principal, @Query() query: InsightsQueryDto) {
    return this.insights.deliveryOf(principal, query);
  }

  @Get('sales/document')
  @ApiOperation({ summary: 'The sales figures as they will be printed, in their design' })
  @ApiEnvelopedResponse(ReportPreviewDto)
  salesPreview(@CurrentPrincipal() principal: Principal, @Query() query: InsightsPreviewQueryDto) {
    return this.preview('insights-sales', principal, query);
  }

  @Get('sales/document/file')
  @RawResponse()
  @ApiOperation({ summary: 'Audited: the sales figures as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  salesFile(
    @CurrentPrincipal() principal: Principal,
    @Query() query: InsightsFileQueryDto,
    @ReqContext() context: RequestContext,
  ) {
    return this.file('insights-sales', principal, query, context);
  }

  @Get('delivery/document')
  @ApiOperation({ summary: 'The delivery figures as they will be printed, in their design' })
  @ApiEnvelopedResponse(ReportPreviewDto)
  deliveryPreview(
    @CurrentPrincipal() principal: Principal,
    @Query() query: InsightsPreviewQueryDto,
  ) {
    return this.preview('insights-delivery', principal, query);
  }

  @Get('delivery/document/file')
  @RawResponse()
  @ApiOperation({ summary: 'Audited: the delivery figures as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  deliveryFile(
    @CurrentPrincipal() principal: Principal,
    @Query() query: InsightsFileQueryDto,
    @ReqContext() context: RequestContext,
  ) {
    return this.file('insights-delivery', principal, query, context);
  }

  private preview(report: InsightsReport, principal: Principal, query: InsightsPreviewQueryDto) {
    const { language, ...filter } = query;
    return this.documents.preview({
      report,
      language,
      principal,
      build: (lines) => this.content.build(report, principal, filter, language, lines),
    });
  }

  private file(
    report: InsightsReport,
    principal: Principal,
    query: InsightsFileQueryDto,
    context: RequestContext,
  ) {
    const { language, format, inline = false, ...filter } = query;
    const { marketId, days, ...rest } = filter;
    return this.documents.file({
      report,
      language,
      format,
      inline,
      principal,
      context,
      build: (lines) => this.content.build(report, principal, filter, language, lines),
      audit: {
        action: 'insights.report_exported',
        resourceType: 'market',
        resourceId: marketId,
        metadata: { ...rest, days: days?.toString() },
      },
    });
  }
}

type InsightsReport = 'insights-sales' | 'insights-delivery';
