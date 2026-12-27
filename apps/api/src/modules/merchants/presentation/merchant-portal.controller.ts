import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { LaterOrders } from '../application/later-orders.service.js';
import { SetStoreLaterOrdersDto, StoreLaterOrdersDto } from './later-orders.dto.js';
import { MembershipAccess } from '../application/membership-access.js';
import { MerchantApplicationService } from '../application/merchant-application.service.js';
import { OwnMerchantApplicationDto } from './merchant-application.dto.js';
import { MembershipService } from '../application/membership.service.js';
import { MerchantPortalService } from '../application/merchant-portal.service.js';
import { StoreService } from '../application/store.service.js';
import { StoreCoverageService } from '../application/store-coverage.service.js';
import {
  BusyDto,
  ClosureDto,
  HoursDto,
  InvitationDto,
  InvitationIssuedDto,
  MemberDto,
  MembershipDto,
  MerchantStoreSettingsDto,
  StoreCoverageDto,
  StoreCoverageMapDto,
  StoreDto,
  StoreStatusChangeDto,
} from './merchant.dto.js';
import { MerchantDocumentService } from '../application/merchant-document.service.js';
import {
  AddMerchantDocumentDto,
  MerchantDocumentDto,
  MerchantDocumentLinkDto,
} from './merchant-document.dto.js';
import { OkDto } from '../../../platform/http/ok.dto.js';

/**
 * Merchant portal (merchant web). `merchant.portal` only opens the door: every route re-checks
 * the caller's membership, branch scope and capability (MembershipAccess). Outside the caller's
 * scope everything is 404.
 */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('merchant')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantPortalController {
  constructor(
    private readonly documents: MerchantDocumentService,
    private readonly access: MembershipAccess,
    private readonly portal: MerchantPortalService,
    private readonly stores: StoreService,
    private readonly memberships: MembershipService,
    private readonly coverage: StoreCoverageService,
    private readonly applications: MerchantApplicationService,
    private readonly laterOrders: LaterOrders,
  ) {}

  @Get('applications')
  @ApiOperation({
    summary: 'My store applications still waiting or refused, with the documents they need',
  })
  @ApiEnvelopedResponse(OwnMerchantApplicationDto, { isArray: true })
  myApplications(@CurrentPrincipal() p: Principal) {
    return this.applications.mineOpen(p.userId);
  }

  @Get('memberships')
  @ApiOperation({ summary: 'Merchants and branches I can work with, with my capabilities' })
  @ApiEnvelopedResponse(MembershipDto, { isArray: true })
  memberships_(@CurrentPrincipal() p: Principal) {
    return this.portal.memberships(p);
  }

  @Get('stores/:storeId')
  @ApiOperation({ summary: 'A branch in my scope (settings, hours, closures, open now)' })
  @ApiEnvelopedResponse(StoreDto)
  async store(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.access.forStore(p, storeId, 'merchant.view', { write: false });
    return this.stores.view(storeId);
  }

  @Get('stores/:storeId/coverage')
  @ApiOperation({ summary: 'Where this branch delivers (set by the platform team, T-GEO-008)' })
  @ApiEnvelopedResponse(StoreCoverageDto)
  async coverageView(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.access.forStore(p, storeId, 'merchant.view', { write: false });
    return this.coverage.view(storeId);
  }

  @Get('stores/:storeId/coverage-map')
  @ApiOperation({ summary: 'This branch and the areas of its city, to draw on a map' })
  @ApiEnvelopedResponse(StoreCoverageMapDto)
  async coverageMap(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.access.forStore(p, storeId, 'merchant.view', { write: false });
    return this.coverage.map(storeId);
  }

  @Patch('stores/:storeId')
  @ApiOperation({ summary: 'Branch settings: names, phone, prep time, minimum order' })
  @ApiEnvelopedResponse(StoreDto)
  async settings(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: MerchantStoreSettingsDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal, storeId, 'store.settings', { write: true });
    return this.stores.updateMerchantSettings(storeId, body, { principal, ctx });
  }

  @Post('stores/:storeId/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Open (ACTIVE) or pause a branch' })
  @ApiEnvelopedResponse(StoreDto)
  async status(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: StoreStatusChangeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal, storeId, 'store.settings', { write: true });
    return this.stores.setMerchantStatus(storeId, body.status, { principal, ctx });
  }

  @Get('stores/:storeId/later-orders')
  @ApiOperation({ summary: 'Orders for a later time: whether allowed, and the store’s settings' })
  @ApiEnvelopedResponse(StoreLaterOrdersDto)
  async laterOrdersView(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.access.forStore(p, storeId, 'merchant.view', { write: false });
    return this.laterOrders.settings(storeId);
  }

  @Put('stores/:storeId/later-orders')
  @ApiOperation({
    summary:
      'Switch orders for a later time, set the notice (up to 24 h) and places per window (owner or manager)',
  })
  @ApiEnvelopedResponse(StoreLaterOrdersDto)
  async setLaterOrders(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: SetStoreLaterOrdersDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal, storeId, 'store.settings', { write: true });
    return this.laterOrders.update(storeId, body, { principal, ctx });
  }

  @Put('stores/:storeId/hours')
  @ApiOperation({ summary: 'Replace the weekly opening hours (city time zone)' })
  @ApiEnvelopedResponse(StoreDto)
  async hours(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: HoursDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal, storeId, 'store.hours', { write: true });
    return this.stores.replaceHours(storeId, body.intervals, { principal, ctx });
  }

  @Post('stores/:storeId/closures')
  @ApiOperation({ summary: 'Add a temporary closure' })
  @ApiEnvelopedResponse(StoreDto, { status: 201 })
  async addClosure(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: ClosureDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal, storeId, 'store.hours', { write: true });
    return this.stores.addClosure(
      storeId,
      { startsAt: new Date(body.startsAt), endsAt: new Date(body.endsAt), reason: body.reason },
      { principal, ctx },
    );
  }

  @Delete('stores/:storeId/closures/:closureId')
  @ApiOperation({ summary: 'Remove a temporary closure' })
  @ApiEnvelopedResponse(StoreDto)
  async removeClosure(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('closureId', new ParseUUIDPipe()) closureId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal, storeId, 'store.hours', { write: true });
    return this.stores.removeClosure(storeId, closureId, { principal, ctx });
  }

  @Put('stores/:storeId/busy')
  @ApiOperation({ summary: 'Busy mode: no new orders for N minutes (null ends it)' })
  @ApiEnvelopedResponse(StoreDto)
  async busy(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: BusyDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal, storeId, 'orders.handle', { write: true });
    return this.stores.setBusy(storeId, body.minutes, { principal, ctx });
  }

  @Get('merchants/:merchantId/members')
  @ApiOperation({ summary: 'Members of my merchant (owners only)' })
  @ApiEnvelopedResponse(MemberDto, { isArray: true })
  async members(
    @CurrentPrincipal() p: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
  ) {
    await this.access.forMerchant(p, merchantId, 'members.manage', { write: false });
    return this.memberships.members(merchantId);
  }

  @RequireRecentAuth()
  @Post('merchants/:merchantId/invitations')
  @ApiOperation({
    summary: 'Invite a manager or staff member (owners only). The token is returned once.',
  })
  @ApiEnvelopedResponse(InvitationIssuedDto, { status: 201 })
  async invite(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Body() body: InvitationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forMerchant(principal, merchantId, 'members.manage', { write: true });
    return this.memberships.invite(merchantId, body, { principal, ctx, asPlatformStaff: false });
  }

  @RequireRecentAuth()
  @Delete('merchants/:merchantId/members/:memberId')
  @ApiOperation({ summary: 'Remove a member (never the last owner)' })
  @ApiEnvelopedResponse(OkDto)
  async removeMember(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forMerchant(principal, merchantId, 'members.manage', { write: true });
    await this.memberships.removeMember(merchantId, memberId, { principal, ctx });
    return { status: 'ok' };
  }

  @Get('merchants/:merchantId/documents')
  @ApiOperation({ summary: 'Verification documents, newest first, up to 200 (OWNER only)' })
  @ApiEnvelopedResponse(MerchantDocumentDto, { isArray: true })
  documentList(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.documents.list(merchantId, { principal, ctx, asPlatformStaff: false });
  }

  @Post('merchants/:merchantId/documents')
  @ApiOperation({ summary: 'Add an uploaded verification document (OWNER only)' })
  @ApiEnvelopedResponse(MerchantDocumentDto, { status: 201 })
  documentAdd(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Body() body: AddMerchantDocumentDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.documents.attach(merchantId, body, { principal, ctx, asPlatformStaff: false });
  }

  @Get('merchants/:merchantId/documents/:documentId/download')
  @ApiOperation({ summary: 'A short-lived URL of one document (OWNER only)' })
  @ApiEnvelopedResponse(MerchantDocumentLinkDto)
  documentDownload(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.documents.download(merchantId, documentId, {
      principal,
      ctx,
      asPlatformStaff: false,
    });
  }
}
