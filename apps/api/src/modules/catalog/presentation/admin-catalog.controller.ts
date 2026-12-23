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
import { CatalogOkDto, ClearPrescriptionDto, PrescriptionProductDto } from './catalog.dto.js';

/**
 * Platform staff: switching a branch's inventory mode keeps stock consistent (D-010), and only they
 * clear a product's prescription mark (D-069).
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/stores')
@RequirePermissions(Permission.MERCHANTS_MANAGE)
export class AdminCatalogController {
  constructor(private readonly catalog: CatalogService) {}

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

  @Get(':storeId/prescription-products')
  @ApiOperation({ summary: 'Products of the branch marked as needing a prescription' })
  @ApiEnvelopedResponse(PrescriptionProductDto, { isArray: true })
  prescriptionProducts(@Param('storeId', new ParseUUIDPipe()) storeId: string) {
    return this.catalog.prescriptionProducts(storeId);
  }

  @Post(':storeId/products/:productId/prescription-clearance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Clear a product's prescription mark, with a reason (audited)" })
  @ApiEnvelopedResponse(CatalogOkDto)
  async clearPrescription(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() body: ClearPrescriptionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.catalog.clearPrescription(storeId, productId, body.reason, { principal, ctx });
    return { status: 'ok' };
  }
}
