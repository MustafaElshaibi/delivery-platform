import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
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
import { GeoAdminService } from '../application/geo-admin.service.js';
import {
  CityDto,
  CreateCityDto,
  CreateServiceAreaDto,
  ServiceAreaDto,
  UpdateCityDto,
  UpdateServiceAreaDto,
} from './geo.dto.js';

/**
 * Cities and service areas (T-GEO-001). Managed as data, never hard-coded (plan §3).
 * Requires `geo.manage` (SUPER_ADMIN only until D-017b decides whether Operations gets it).
 * Every change is audited. Nothing is deleted: deactivate instead.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/geo')
@RequirePermissions(Permission.GEO_MANAGE)
export class AdminGeoController {
  constructor(private readonly geo: GeoAdminService) {}

  @Get('cities')
  @ApiOperation({ summary: 'List cities' })
  @ApiEnvelopedResponse(CityDto, { isArray: true })
  listCities() {
    return this.geo.listCities();
  }

  @Post('cities')
  @ApiOperation({ summary: 'Create a city (inactive by default)' })
  @ApiEnvelopedResponse(CityDto, { status: 201 })
  createCity(
    @CurrentPrincipal() actor: Principal,
    @Body() body: CreateCityDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.geo.createCity(actor, body, ctx);
  }

  @Patch('cities/:cityId')
  @ApiOperation({ summary: 'Rename, change time zone, activate or deactivate a city' })
  @ApiEnvelopedResponse(CityDto)
  updateCity(
    @CurrentPrincipal() actor: Principal,
    @Param('cityId', new ParseUUIDPipe()) cityId: string,
    @Body() body: UpdateCityDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.geo.updateCity(actor, cityId, body, ctx);
  }

  @Get('cities/:cityId/service-areas')
  @ApiOperation({ summary: "List a city's service areas with their boundaries" })
  @ApiEnvelopedResponse(ServiceAreaDto, { isArray: true })
  listAreas(@Param('cityId', new ParseUUIDPipe()) cityId: string) {
    return this.geo.listAreas(cityId);
  }

  @Post('cities/:cityId/service-areas')
  @ApiOperation({ summary: 'Create a service area from a GeoJSON polygon (inactive by default)' })
  @ApiEnvelopedResponse(ServiceAreaDto, { status: 201 })
  createArea(
    @CurrentPrincipal() actor: Principal,
    @Param('cityId', new ParseUUIDPipe()) cityId: string,
    @Body() body: CreateServiceAreaDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.geo.createArea(actor, cityId, body, ctx);
  }

  @Patch('service-areas/:areaId')
  @ApiOperation({ summary: 'Rename, reshape, activate or deactivate a service area' })
  @ApiEnvelopedResponse(ServiceAreaDto)
  updateArea(
    @CurrentPrincipal() actor: Principal,
    @Param('areaId', new ParseUUIDPipe()) areaId: string,
    @Body() body: UpdateServiceAreaDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.geo.updateArea(actor, areaId, body, ctx);
  }
}
