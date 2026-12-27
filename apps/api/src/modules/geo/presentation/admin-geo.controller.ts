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
import { HierarchyAdminService } from '../application/hierarchy-admin.service.js';
import { MarketAdminService } from '../application/market-admin.service.js';
import {
  CountryDto,
  CreateCountryDto,
  GeoChoicesDto,
  CreateRegionDto,
  RegionDto,
  UpdateCountryDto,
  UpdateRegionDto,
  CityDto,
  MarketReadinessDto,
  CreateCityDto,
  CreateMarketDto,
  MarketDto,
  UpdateMarketDto,
  CreateServiceAreaDto,
  ServiceAreaDto,
  UpdateCityDto,
  UpdateServiceAreaDto,
} from './geo.dto.js';

/**
 * Cities and service areas (T-GEO-001). Managed as data, never hard-coded (plan §3).
 * Requires `geo.manage`: Operations and SUPER_ADMIN (D-017c).
 * Every change is audited. Nothing is deleted: deactivate instead.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/geo')
@RequirePermissions(Permission.GEO_MANAGE)
export class AdminGeoController {
  constructor(
    private readonly geo: GeoAdminService,
    private readonly markets: MarketAdminService,
    private readonly hierarchy: HierarchyAdminService,
  ) {}

  @Get('choices')
  @ApiOperation({ summary: 'Every country and currency that can be added, with time zones' })
  @ApiEnvelopedResponse(GeoChoicesDto)
  choices() {
    return this.hierarchy.choices();
  }

  @Get('countries')
  @ApiOperation({ summary: 'Countries (ISO reference data, inactive until configured; D-004)' })
  @ApiEnvelopedResponse(CountryDto, { isArray: true })
  listCountries() {
    return this.hierarchy.listCountries();
  }

  @Post('countries')
  @ApiOperation({ summary: 'Add a country (inactive)' })
  @ApiEnvelopedResponse(CountryDto, { status: 201 })
  createCountry(
    @CurrentPrincipal() actor: Principal,
    @Body() body: CreateCountryDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.hierarchy.createCountry(actor, body, ctx);
  }

  @Patch('countries/:code')
  @ApiOperation({ summary: 'Rename, set dialling code or language, activate or deactivate' })
  @ApiEnvelopedResponse(CountryDto)
  updateCountry(
    @CurrentPrincipal() actor: Principal,
    @Param('code') code: string,
    @Body() body: UpdateCountryDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.hierarchy.updateCountry(actor, code, body, ctx);
  }

  @Get('countries/:code/regions')
  @ApiOperation({ summary: 'Administrative regions (governorates) of a country' })
  @ApiEnvelopedResponse(RegionDto, { isArray: true })
  listRegions(@Param('code') code: string) {
    return this.hierarchy.listRegions(code);
  }

  @Post('countries/:code/regions')
  @ApiOperation({ summary: 'Add a region (inactive by default; active needs an active country)' })
  @ApiEnvelopedResponse(RegionDto, { status: 201 })
  createRegion(
    @CurrentPrincipal() actor: Principal,
    @Param('code') code: string,
    @Body() body: CreateRegionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.hierarchy.createRegion(actor, code, body, ctx);
  }

  @Patch('regions/:regionId')
  @ApiOperation({ summary: 'Rename, activate or deactivate a region' })
  @ApiEnvelopedResponse(RegionDto)
  updateRegion(
    @CurrentPrincipal() actor: Principal,
    @Param('regionId', new ParseUUIDPipe()) regionId: string,
    @Body() body: UpdateRegionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.hierarchy.updateRegion(actor, regionId, body, ctx);
  }

  @Get('markets')
  @ApiOperation({ summary: 'List markets (settlement regimes, D-004)' })
  @ApiEnvelopedResponse(MarketDto, { isArray: true })
  listMarkets() {
    return this.markets.list();
  }

  @Post('markets')
  @ApiOperation({ summary: 'Create a market in a country (always inactive until configured)' })
  @ApiEnvelopedResponse(MarketDto, { status: 201 })
  createMarket(
    @CurrentPrincipal() actor: Principal,
    @Body() body: CreateMarketDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.markets.create(actor, body, ctx);
  }

  @Get('markets/:marketId/readiness')
  @ApiOperation({
    summary: 'What a market still needs before activation (country, cash limit, default pricing)',
  })
  @ApiEnvelopedResponse(MarketReadinessDto)
  readiness(@Param('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.markets.readinessOf(marketId);
  }

  @Patch('markets/:marketId')
  @ApiOperation({ summary: 'Rename, change cash rounding (future orders), activate or deactivate' })
  @ApiEnvelopedResponse(MarketDto)
  updateMarket(
    @CurrentPrincipal() actor: Principal,
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Body() body: UpdateMarketDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.markets.update(actor, marketId, body, ctx);
  }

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
