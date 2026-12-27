import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { DomainError } from '../../../common/errors/domain-error.js';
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
import { MerchantApplicationService } from '../application/merchant-application.service.js';
import {
  ApplicationQueryDto,
  MerchantApplicationDetailDto,
  MerchantApplicationSummaryDto,
} from './merchant-application.dto.js';
import { LaterOrders } from '../application/later-orders.service.js';
import { StoreLaterOrdersDto } from './later-orders.dto.js';
import { MerchantAdminService } from '../application/merchant-admin.service.js';
import { MembershipService } from '../application/membership.service.js';
import { StoreCoverageService } from '../application/store-coverage.service.js';
import { StorePictures } from '../application/store-pictures.service.js';
import { StoreService } from '../application/store.service.js';
import type { MerchantStatusValue } from '../domain/merchant-rules.js';
import {
  AdminStoreSettingsDto,
  CreateMerchantDto,
  CreateStoreDto,
  InvitationDto,
  InvitationIssuedDto,
  MerchantDetailDto,
  MerchantStatusDto,
  MerchantSummaryDto,
  SetStoreCoverageDto,
  StoreCoverageDto,
  StoreCoverageMapDto,
  StoreDto,
  StorePictureRemovalDto,
  StoreSuspensionDto,
} from './merchant.dto.js';

const PICTURE_SLOTS = ['logo', 'cover'] as const;
const STATUSES: readonly MerchantStatusValue[] = [
  'PENDING_REVIEW',
  'ACTIVE',
  'SUSPENDED',
  'REJECTED',
];
import { MerchantDocumentService } from '../application/merchant-document.service.js';
import {
  AddMerchantDocumentDto,
  MerchantDocumentDto,
  MerchantDocumentLinkDto,
  ReviewMerchantDocumentDto,
  WithdrawMerchantDocumentDto,
  WithdrawnMerchantDocumentDto,
} from './merchant-document.dto.js';
import { OkDto } from '../../../platform/http/ok.dto.js';

/**
 * Platform administration of merchants and branches (D-022). `merchants.manage`: Operations and
 * super admins (D-017 matrix). Every mutation is audited.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
@RequirePermissions(Permission.MERCHANTS_MANAGE)
export class AdminMerchantsController {
  constructor(
    private readonly documents: MerchantDocumentService,
    private readonly merchants: MerchantAdminService,
    private readonly stores: StoreService,
    private readonly memberships: MembershipService,
    private readonly coverage: StoreCoverageService,
    private readonly applications: MerchantApplicationService,
    private readonly pictures: StorePictures,
    private readonly laterOrders: LaterOrders,
  ) {}

  @Get('merchant-applications')
  @ApiOperation({
    summary: 'Store applications, newest first, up to 200 (decide with the merchant status)',
  })
  @ApiEnvelopedResponse(MerchantApplicationSummaryDto, { isArray: true })
  applicationList(@Query() query: ApplicationQueryDto) {
    return this.applications.listForStaff(query);
  }

  @Get('merchant-applications/:applicationId')
  @ApiOperation({ summary: 'One application: applicant, branch, map position and documents' })
  @ApiEnvelopedResponse(MerchantApplicationDetailDto)
  application(@Param('applicationId', new ParseUUIDPipe()) applicationId: string) {
    return this.applications.getForStaff(applicationId);
  }

  @Get('merchants')
  @ApiOperation({ summary: 'List merchants (newest first, up to 200)' })
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiEnvelopedResponse(MerchantSummaryDto, { isArray: true })
  list(@Query('status') status?: string) {
    if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Unknown status.', [
        { field: 'status', issue: 'unknown' },
      ]);
    }
    return this.merchants.list(status as MerchantStatusValue | undefined);
  }

  @Post('merchants')
  @ApiOperation({ summary: 'Create a merchant organisation (PENDING_REVIEW)' })
  @ApiEnvelopedResponse(MerchantDetailDto, { status: 201 })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateMerchantDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.merchants.create(body, { principal, ctx });
  }

  @Get('merchants/:merchantId')
  @ApiOperation({ summary: 'Merchant with branches, members and pending invitations' })
  @ApiEnvelopedResponse(MerchantDetailDto)
  get(@Param('merchantId', new ParseUUIDPipe()) merchantId: string) {
    return this.merchants.get(merchantId);
  }

  @Post('merchants/:merchantId/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve (ACTIVE), suspend or reject a merchant' })
  @ApiEnvelopedResponse(MerchantDetailDto)
  setStatus(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Body() body: MerchantStatusDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.merchants.setStatus(merchantId, body.status, body.reason, { principal, ctx });
  }

  @Post('merchants/:merchantId/stores')
  @ApiOperation({ summary: "Create a branch (its city must be in the merchant's market)" })
  @ApiEnvelopedResponse(StoreDto, { status: 201 })
  createStore(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Body() body: CreateStoreDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.stores.create(merchantId, body, { principal, ctx });
  }

  @Patch('stores/:storeId/admin-settings')
  @ApiOperation({ summary: 'Change the delivery mode (admin only)' })
  @ApiEnvelopedResponse(StoreDto)
  adminSettings(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: AdminStoreSettingsDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.stores.updateAdminSettings(storeId, body, { principal, ctx });
  }

  @Get('stores/:storeId/later-orders')
  @ApiOperation({ summary: 'A branch’s settings for orders for a later time (T-ORDER-011)' })
  @ApiEnvelopedResponse(StoreLaterOrdersDto)
  laterOrdersView(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.laterOrders.settings(storeId);
  }

  @Get('stores/:storeId/coverage')
  @ApiOperation({ summary: 'Delivery coverage of a branch (T-GEO-008)' })
  @ApiEnvelopedResponse(StoreCoverageDto)
  coverageView(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.coverage.view(storeId);
  }

  @Get('stores/:storeId/coverage-map')
  @ApiOperation({ summary: 'A branch and the areas of its city, to draw on a map' })
  @ApiEnvelopedResponse(StoreCoverageMapDto)
  coverageMap(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.coverage.map(storeId);
  }

  @Put('stores/:storeId/coverage')
  @ApiOperation({
    summary:
      'Set where a branch delivers: city-wide with exclusions, or selected areas (T-GEO-008)',
    description:
      'Replaces the coverage as a whole. Areas must be service areas of the branch city ' +
      '(422 COVERAGE_AREA_OUTSIDE_CITY); shape errors are 400 COVERAGE_INVALID. Audited with the ' +
      'reason. Placed orders are not affected.',
  })
  @ApiEnvelopedResponse(StoreCoverageDto)
  setCoverage(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: SetStoreCoverageDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.coverage.set(storeId, body, { principal, ctx });
  }

  @Post('stores/:storeId/suspension')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suspend a branch or lift the suspension (back to PAUSED)' })
  @ApiEnvelopedResponse(StoreDto)
  suspension(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: StoreSuspensionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.stores.setAdminSuspension(storeId, body.suspended, body.reason, { principal, ctx });
  }

  @Post('stores/:storeId/pictures/:slot/removal')
  @HttpCode(200)
  @ApiOperation({
    summary: "Take down a branch's logo or cover that breaks the rules, with a reason (audited)",
    description:
      'The file is deleted and leaves every branch that shows it. 409 STORE_PICTURE_CHANGED ' +
      'when the merchant replaced it meanwhile. The merchant is not notified.',
  })
  @ApiParam({ name: 'slot', enum: PICTURE_SLOTS })
  @ApiEnvelopedResponse(StoreDto)
  removePicture(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('slot', new ParseEnumPipe(PICTURE_SLOTS)) slot: (typeof PICTURE_SLOTS)[number],
    @Body() body: StorePictureRemovalDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.pictures.remove(storeId, slot, body, { principal, ctx });
  }

  @Post('merchants/:merchantId/invitations')
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Invite a member (incl. the first OWNER). The token is returned once.' })
  @ApiEnvelopedResponse(InvitationIssuedDto, { status: 201 })
  invite(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Body() body: InvitationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.memberships.invite(merchantId, body, { principal, ctx, asPlatformStaff: true });
  }

  @Delete('merchants/:merchantId/members/:memberId')
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Remove a member (never the last owner)' })
  @ApiEnvelopedResponse(OkDto)
  async removeMember(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.memberships.removeMember(merchantId, memberId, { principal, ctx });
    return { status: 'ok' };
  }

  @Get('merchants/:merchantId/documents')
  @ApiOperation({ summary: 'Verification documents, newest first, up to 200' })
  @ApiEnvelopedResponse(MerchantDocumentDto, { isArray: true })
  documentList(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.documents.list(merchantId, { principal, ctx, asPlatformStaff: true });
  }

  @Post('merchants/:merchantId/documents')
  @ApiOperation({ summary: 'Add an uploaded verification document' })
  @ApiEnvelopedResponse(MerchantDocumentDto, { status: 201 })
  documentAdd(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Body() body: AddMerchantDocumentDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.documents.attach(merchantId, body, { principal, ctx, asPlatformStaff: true });
  }

  @Get('merchants/:merchantId/documents/:documentId/download')
  @ApiOperation({ summary: 'A short-lived URL of one document (audited)' })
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
      asPlatformStaff: true,
    });
  }

  @Post('merchants/:merchantId/documents/:documentId/review')
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept or reject a document, with a reason (once)' })
  @ApiEnvelopedResponse(MerchantDocumentDto)
  documentReview(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Body() body: ReviewMerchantDocumentDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.documents.review(merchantId, documentId, body, {
      principal,
      ctx,
      asPlatformStaff: true,
    });
  }

  @Post('merchants/:merchantId/documents/:documentId/withdrawal')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw the acceptance of a document, with a reason' })
  @ApiEnvelopedResponse(WithdrawnMerchantDocumentDto)
  documentWithdrawal(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Body() body: WithdrawMerchantDocumentDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.documents.withdrawAcceptance(merchantId, documentId, body.reason, {
      principal,
      ctx,
      asPlatformStaff: true,
    });
  }
}
