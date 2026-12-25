import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OkDto } from '../../../platform/http/ok.dto.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { BannerAdmin, type BannerLinkInput } from '../application/banner-admin.service.js';
import {
  BannerDto,
  type BannerLinkDto,
  BannerTargetsDto,
  BannerTargetsQueryDto,
  CreateBannerDto,
  RemoveBannerDto,
  UpdateBannerDto,
} from './banner.dto.js';

/** Home banners (T-CONTENT-001). `banners.manage`: Operations and super admins. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
@RequirePermissions(Permission.BANNERS_MANAGE)
export class AdminBannersController {
  constructor(private readonly banners: BannerAdmin) {}

  @Get('markets/:marketId/banners')
  @ApiOperation({ summary: "A market's banners in order, running or not (removed ones left out)" })
  @ApiEnvelopedResponse(BannerDto, { isArray: true })
  list(@Param('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.banners.list(marketId);
  }

  @Get('markets/:marketId/banner-targets')
  @ApiOperation({ summary: 'The stores and store types a banner of this market can link to' })
  @ApiEnvelopedResponse(BannerTargetsDto)
  targets(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Query() query: BannerTargetsQueryDto,
  ) {
    return this.banners.targets(marketId, query.q);
  }

  @Post('markets/:marketId/banners')
  @ApiOperation({
    summary:
      'Add a banner. 400 BANNER_LINK_INVALID (not in this market) or IMAGE_NOT_USABLE; 409 BANNER_IMAGE_IN_USE; 422 BANNER_LIMIT_REACHED (100 per market)',
  })
  @ApiEnvelopedResponse(BannerDto, { status: 201 })
  create(
    @CurrentPrincipal() principal: Principal,
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Body() body: CreateBannerDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.banners.create(
      marketId,
      {
        ...body,
        link: linkInput(body.link),
        startsAt: new Date(body.startsAt),
        endsAt: new Date(body.endsAt),
      },
      { principal, ctx },
    );
  }

  @Patch('banners/:bannerId')
  @ApiOperation({
    summary: 'Change, order or switch off a banner (409 BANNER_VERSION_CONFLICT when stale)',
  })
  @ApiEnvelopedResponse(BannerDto)
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('bannerId', new ParseUUIDPipe()) bannerId: string,
    @Body() body: UpdateBannerDto,
    @ReqContext() ctx: RequestContext,
  ) {
    const { link, startsAt, endsAt, ...rest } = body;
    return this.banners.update(
      bannerId,
      {
        ...rest,
        ...(link === undefined ? {} : { link: linkInput(link) }),
        ...(startsAt === undefined ? {} : { startsAt: new Date(startsAt) }),
        ...(endsAt === undefined ? {} : { endsAt: new Date(endsAt) }),
      },
      { principal, ctx },
    );
  }

  @Post('banners/:bannerId/removal')
  @HttpCode(200)
  @ApiOperation({ summary: 'Remove a banner and delete its picture' })
  @ApiEnvelopedResponse(OkDto)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param('bannerId', new ParseUUIDPipe()) bannerId: string,
    @Body() body: RemoveBannerDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.banners.remove(bannerId, body.expectedVersion, { principal, ctx });
    return { status: 'ok' };
  }
}

/** The validated link; only the field its type names is kept. */
function linkInput(link: BannerLinkDto | null | undefined): BannerLinkInput | null {
  if (!link) return null;
  return link.type === 'STORE'
    ? { type: 'STORE', storeId: link.storeId! }
    : { type: 'STORE_TYPE', storeTypeCode: link.storeTypeCode! };
}
