import { Body, Controller, Get, Headers, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { AuthRateLimit } from '../../../platform/rate-limit/rate-limit.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { MerchantApplicationService } from '../application/merchant-application.service.js';
import {
  ApplicationOptionsDto,
  MerchantApplicationRequestDto,
  OwnMerchantApplicationDto,
} from './merchant-application.dto.js';

/**
 * "Add your store" in the customer app (T-MERCHANT-009): the signed-in customer's own
 * application only. `orders.own` belongs to the CUSTOMER role.
 */
@ApiTags('merchant-applications')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('me/merchant-application')
@RequirePermissions(Permission.ORDERS_OWN)
export class MerchantApplicationsController {
  constructor(private readonly applications: MerchantApplicationService) {}

  @Get('options')
  @ApiOperation({ summary: 'Markets, cities and store kinds that can be named' })
  @ApiEnvelopedResponse(ApplicationOptionsDto)
  options() {
    return this.applications.options();
  }

  @Get()
  @ApiOperation({
    summary: 'My latest application and what to do next. 404 MERCHANT_APPLICATION_NOT_FOUND',
  })
  @ApiEnvelopedResponse(OwnMerchantApplicationDto)
  mine(@CurrentPrincipal() p: Principal) {
    return this.applications.mine(p.userId);
  }

  @AuthRateLimit()
  @Post()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: '8–128 chars; a retry replays the first result',
  })
  @ApiOperation({
    summary:
      'Add my store (verified phone). 409 MERCHANT_APPLICATION_EXISTS, 422 MERCHANT_APPLICATION_LIMIT or STORE_TYPE_NOT_AVAILABLE',
  })
  @ApiEnvelopedResponse(OwnMerchantApplicationDto, { status: 201 })
  apply(
    @CurrentPrincipal() principal: Principal,
    @Body() body: MerchantApplicationRequestDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.applications.apply(principal, body, key ?? '', ctx);
  }
}
