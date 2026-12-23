import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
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
import { ProductPictureDto } from './catalog.dto.js';

/** Platform staff: switching a branch's inventory mode keeps stock consistent (D-010). */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/stores')
@RequirePermissions(Permission.MERCHANTS_MANAGE)
export class AdminCatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get(':storeId/product-pictures')
  @ApiOperation({ summary: 'Pictures on the products of a branch, by product name' })
  @ApiEnvelopedResponse(ProductPictureDto, { isArray: true })
  pictures(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.catalog.productPictures(storeId);
  }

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
}
