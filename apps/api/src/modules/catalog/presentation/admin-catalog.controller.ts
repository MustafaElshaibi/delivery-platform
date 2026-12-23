import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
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
} from '../../identity/identity.public.js';
import { InventoryModeDto, StoreDto } from '../../merchants/merchants.public.js';
import { CatalogService } from '../application/catalog.service.js';
import { ProductImageRemoval } from '../application/product-image-removal.js';
import {
  AdminProductDto,
  AdminProductsQueryDto,
  CatalogOkDto,
  PrescriptionReasonDto,
  ProductPictureRemovalDto,
} from './catalog.dto.js';

/**
 * Platform staff: switching a branch's inventory mode keeps stock consistent (D-010); they review a
 * branch's products and set or clear the prescription mark (D-069), and
 * take down a picture that breaks the rules (T-MERCHANT-010).
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/stores')
@RequirePermissions(Permission.MERCHANTS_MANAGE)
export class AdminCatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly images: ProductImageRemoval,
  ) {}

  @Patch(':storeId/inventory-mode')
  @ApiOperation({
    summary:
      'Switch AVAILABILITY_ONLY ⇄ TRACKED (creates stock rows; refused with open reservations)',
  })
  @ApiEnvelopedResponse(StoreDto)
  change(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: InventoryModeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.catalog.changeInventoryMode(storeId, body.inventoryMode, { principal, ctx });
  }

  @Get(':storeId/products')
  @ApiOperation({
    summary: 'Every product of a branch that is not deleted, newest first (up to 200 a page)',
  })
  @ApiEnvelopedResponse(AdminProductDto, { isArray: true, paged: true })
  products(
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() query: AdminProductsQueryDto,
  ) {
    const { requiresPrescription, ...rest } = query;
    return this.catalog.adminProducts(storeId, {
      ...rest,
      ...(requiresPrescription ? { requiresPrescription: requiresPrescription === 'true' } : {}),
    });
  }

  @Post(':storeId/products/:productId/prescription-mark')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a missing prescription mark, with a reason (audited)' })
  @ApiEnvelopedResponse(CatalogOkDto)
  async markPrescription(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() body: PrescriptionReasonDto,
    @ReqContext() ctx: RequestContext,
  ) {
    const actor = { principal, ctx };
    await this.catalog.setPrescriptionMark(storeId, productId, true, body.reason, actor);
    return { status: 'ok' };
  }

  @Post(':storeId/products/:productId/prescription-clearance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Clear a product's prescription mark, with a reason (audited)" })
  @ApiEnvelopedResponse(CatalogOkDto)
  async clearPrescription(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() body: PrescriptionReasonDto,
    @ReqContext() ctx: RequestContext,
  ) {
    const actor = { principal, ctx };
    await this.catalog.setPrescriptionMark(storeId, productId, false, body.reason, actor);
    return { status: 'ok' };
  }

  @Post(':storeId/products/:productId/picture-removal')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Take down a product's picture that breaks the rules, with a reason (audited)",
    description:
      'The file is deleted and leaves every product that shows it. 409 PRODUCT_PICTURE_CHANGED ' +
      'when the merchant replaced it meanwhile. The merchant is not notified.',
  })
  @ApiEnvelopedResponse(CatalogOkDto)
  async removePicture(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() body: ProductPictureRemovalDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.images.remove(storeId, productId, body, { principal, ctx });
    return { status: 'ok' };
  }
}
