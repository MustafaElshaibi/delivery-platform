import {
  Body,
  Controller,
  Delete,
  Get,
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
} from '../../identity/identity.public.js';
import { InventoryService } from '../../inventory/inventory.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';
import { CatalogService } from '../application/catalog.service.js';
import {
  ProductAvailabilityDto,
  CatalogOkDto,
  CategoryDto,
  CategoryInputDto,
  CategoryUpdateDto,
  CreateProductDto,
  ProductDto,
  StockAdjustDto,
  StockDto,
  UpdateProductDto,
} from './catalog.dto.js';

/**
 * Branch catalog and stock for merchant members (T-CATALOG-001/002, T-INVENTORY-001). Every
 * route checks membership, branch scope and capability (outside scope → 404).
 */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('merchant/stores/:storeId')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantCatalogController {
  constructor(
    private readonly access: MembershipAccess,
    private readonly catalog: CatalogService,
    private readonly inventory: InventoryService,
  ) {}

  @Get('catalog')
  @ApiOperation({ summary: 'Categories with products, variants and option groups' })
  @ApiEnvelopedResponse(CategoryDto, { isArray: true })
  async view(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.access.forStore(p.userId, storeId, 'merchant.view', { write: false });
    return this.catalog.view(storeId);
  }

  @Post('categories')
  @ApiOperation({ summary: 'Create a category' })
  @ApiEnvelopedResponse(CategoryDto, { status: 201 })
  async createCategory(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: CategoryInputDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal.userId, storeId, 'catalog.manage', { write: true });
    return this.catalog.createCategory(storeId, body, { principal, ctx });
  }

  @Patch('categories/:categoryId')
  @ApiOperation({ summary: 'Rename, reorder, hide or show a category' })
  @ApiEnvelopedResponse(CatalogOkDto)
  async updateCategory(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('categoryId', new ParseUUIDPipe()) categoryId: string,
    @Body() body: CategoryUpdateDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal.userId, storeId, 'catalog.manage', { write: true });
    await this.catalog.updateCategory(storeId, categoryId, body, { principal, ctx });
    return { status: 'ok' };
  }

  @Post('products')
  @ApiOperation({ summary: 'Create a product with its variants and option groups' })
  @ApiEnvelopedResponse(ProductDto, { status: 201 })
  async createProduct(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: CreateProductDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal.userId, storeId, 'catalog.manage', { write: true });
    return this.catalog.createProduct(storeId, body, { principal, ctx });
  }

  @Patch('products/:productId')
  @ApiOperation({ summary: 'Edit a product (name, price, category, active, order)' })
  @ApiEnvelopedResponse(ProductDto)
  async updateProduct(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() body: UpdateProductDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal.userId, storeId, 'catalog.manage', { write: true });
    return this.catalog.updateProduct(storeId, productId, body, { principal, ctx });
  }

  @Delete('products/:productId')
  @ApiOperation({ summary: 'Remove a product (soft delete; past orders keep their snapshot)' })
  @ApiEnvelopedResponse(CatalogOkDto)
  async deleteProduct(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal.userId, storeId, 'catalog.manage', { write: true });
    await this.catalog.deleteProduct(storeId, productId, { principal, ctx });
    return { status: 'ok' };
  }

  @Put('products/:productId/availability')
  @ApiOperation({ summary: 'Mark a product, variant or option available or sold out' })
  @ApiEnvelopedResponse(ProductDto)
  async availability(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() body: ProductAvailabilityDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.access.forStore(principal.userId, storeId, 'inventory.availability', {
      write: true,
    });
    return this.catalog.setAvailability(storeId, productId, body, { principal, ctx });
  }

  @Get('inventory')
  @ApiOperation({ summary: 'Stock per sellable unit (TRACKED branches)' })
  @ApiEnvelopedResponse(StockDto, { isArray: true })
  async stock(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
  ) {
    await this.access.forStore(p.userId, storeId, 'merchant.view', { write: false });
    return this.inventory.list(storeId);
  }

  @Post('inventory/:itemId/adjust')
  @ApiOperation({ summary: 'Set the on-hand count after a stock count (reason required)' })
  @ApiEnvelopedResponse(StockDto)
  async adjust(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() body: StockAdjustDto,
  ) {
    await this.access.forStore(principal.userId, storeId, 'inventory.manage', { write: true });
    return this.inventory.adjust(itemId, { ...body, actorId: principal.userId, storeId });
  }
}
