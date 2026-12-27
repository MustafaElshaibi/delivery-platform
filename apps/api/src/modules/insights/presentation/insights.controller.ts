import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { InsightsService } from '../application/insights.service.js';
import { InsightsDeliveryDto, InsightsQueryDto, InsightsSalesDto } from './insights.dto.js';

/** How a market does, for staff (T-WEB-020). Read only; no customer is named. */
@ApiTags('admin-insights')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/insights')
@RequirePermissions(Permission.INSIGHTS_READ)
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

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
}
