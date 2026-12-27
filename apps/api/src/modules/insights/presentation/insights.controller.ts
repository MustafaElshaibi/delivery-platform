import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  IntersectionType,
} from '@nestjs/swagger';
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
import { InsightsDocuments } from '../application/insights-documents.service.js';
import { InsightsService } from '../application/insights.service.js';
import { InsightsDeliveryDto, InsightsQueryDto, InsightsSalesDto } from './insights.dto.js';

class InsightsPreviewQuery extends IntersectionType(InsightsQueryDto, ReportLanguageQuery) {}
class InsightsFileQuery extends IntersectionType(InsightsQueryDto, ReportFileQuery) {}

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

  @Get('document')
  @ApiOperation({ summary: 'Both answers as one report, as it will be printed, in its design' })
  @ApiEnvelopedResponse(ReportPreviewDto)
  document(@CurrentPrincipal() principal: Principal, @Query() query: InsightsPreviewQuery) {
    const { language, ...filter } = query;
    return this.documents.preview({
      report: 'insights',
      language,
      principal,
      build: (lines) => this.content.build(principal, filter, language, lines),
    });
  }

  @Get('document/file')
  @RawResponse()
  @ApiOperation({ summary: 'Audited: the insights report as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  file(
    @Query() query: InsightsFileQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    const { language, format, inline, ...filter } = query;
    return this.documents.file({
      report: 'insights',
      language,
      format,
      inline: inline ?? false,
      principal,
      context,
      build: (lines) => this.content.build(principal, filter, language, lines),
      audit: {
        action: 'insights.report_exported',
        resourceType: 'insights',
        metadata: { ...filter, days: filter.days === undefined ? undefined : String(filter.days) },
      },
    });
  }
}
