import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { StoreTypesAdminService } from '../application/store-types-admin.service.js';
import {
  CreateStoreTypeDto,
  SetStoreTypeLaterOrdersDto,
  SetStoreTypeMarketDto,
  StoreTypeDto,
  UpdateStoreTypeDto,
} from './store-type.dto.js';

/**
 * Store types (D-068). `store_types.manage`: Operations and super admins. Step-up and
 * `markets.activate` for regulated types are checked in the service, where the type is known.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/store-types')
@RequirePermissions(Permission.STORE_TYPES_MANAGE)
export class AdminStoreTypesController {
  constructor(private readonly types: StoreTypesAdminService) {}

  @Get()
  @ApiOperation({ summary: 'Every store type, with its market switches and branch counts' })
  @ApiEnvelopedResponse(StoreTypeDto, { isArray: true })
  list() {
    return this.types.list();
  }

  @Post()
  @ApiOperation({ summary: 'Create a store type (offered nowhere until enabled per market)' })
  @ApiEnvelopedResponse(StoreTypeDto, { status: 201 })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateStoreTypeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.types.create(body, { principal, ctx });
  }

  @Patch(':storeTypeId')
  @ApiOperation({ summary: 'Change a store type (409 when expectedVersion is stale)' })
  @ApiEnvelopedResponse(StoreTypeDto)
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('storeTypeId', new ParseUUIDPipe()) storeTypeId: string,
    @Body() body: UpdateStoreTypeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.types.update(storeTypeId, body, { principal, ctx });
  }

  @Put(':storeTypeId/markets/:marketId')
  @ApiOperation({ summary: 'Offer or withdraw a type in a market' })
  @ApiEnvelopedResponse(StoreTypeDto)
  setMarket(
    @CurrentPrincipal() principal: Principal,
    @Param('storeTypeId', new ParseUUIDPipe()) storeTypeId: string,
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Body() body: SetStoreTypeMarketDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.types.setMarket(storeTypeId, marketId, body, { principal, ctx });
  }

  @Put(':storeTypeId/markets/:marketId/later-orders')
  @ApiOperation({
    summary: 'Allow or withdraw orders for a later time for a type in a market (D-102)',
  })
  @ApiEnvelopedResponse(StoreTypeDto)
  setLaterOrders(
    @CurrentPrincipal() principal: Principal,
    @Param('storeTypeId', new ParseUUIDPipe()) storeTypeId: string,
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Body() body: SetStoreTypeLaterOrdersDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.types.setLaterOrders(storeTypeId, marketId, body, { principal, ctx });
  }
}
