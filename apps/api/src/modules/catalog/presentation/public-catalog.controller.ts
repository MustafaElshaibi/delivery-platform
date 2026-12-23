import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { DomainError } from '../../../common/errors/domain-error.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { PublicStores } from '../../merchants/merchants.public.js';
import { CatalogQueries } from '../application/catalog-queries.js';

class PublicOptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ description: 'Minor units' }) priceMinor!: string;
  @ApiProperty() isAvailable!: boolean;
}

class PublicOptionGroupDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty() minSelect!: number;
  @ApiProperty() maxSelect!: number;
  @ApiProperty({ type: [PublicOptionDto] }) options!: PublicOptionDto[];
}

class PublicVariantDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ description: 'Minor units' }) priceMinor!: string;
  @ApiProperty() isAvailable!: boolean;
}

export class PublicProductDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) categoryId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ description: 'Minor units (with variants, each variant has its own price)' })
  priceMinor!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Public URL of the picture' })
  imageUrl!: string | null;
  @ApiProperty({ description: 'Listed, but not sold in the app (D-069): cannot be ordered' })
  requiresPrescription!: boolean;
  @ApiProperty({ type: [PublicVariantDto] }) variants!: PublicVariantDto[];
  @ApiProperty({ type: [PublicOptionGroupDto] }) optionGroups!: PublicOptionGroupDto[];
}

export class PublicCategoryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
}

class CategoriesQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() storeId!: string;
}

class ProductsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) q?: string;
}

/**
 * Customer menu (T-CATALOG-004). Only visible branches; only active categories and active,
 * available products. Stock quantities are never exposed.
 */
@ApiTags('stores')
@ApiErrorResponses(400, 404)
@Controller()
@Public()
export class PublicCatalogController {
  constructor(
    private readonly catalog: CatalogQueries,
    private readonly stores: PublicStores,
  ) {}

  @Get('categories')
  @ApiOperation({ summary: 'Active categories of a visible branch' })
  @ApiEnvelopedResponse(PublicCategoryDto, { isArray: true })
  async categories(@Query() query: CategoriesQueryDto) {
    await this.stores.get(query.storeId);
    return this.catalog.publicCategories(query.storeId);
  }

  @Get('stores/:storeId/products')
  @ApiOperation({ summary: 'Available products of a visible branch (filter by category or name)' })
  @ApiEnvelopedResponse(PublicProductDto, { isArray: true })
  async products(
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() query: ProductsQueryDto,
  ) {
    await this.stores.get(storeId);
    return this.catalog.publicProducts(storeId, query);
  }

  @Get('products/:productId')
  @ApiOperation({ summary: 'A product with its variants and option groups' })
  @ApiEnvelopedResponse(PublicProductDto)
  async product(@Param('productId', new ParseUUIDPipe()) productId: string) {
    const product = await this.catalog.publicProduct(productId);
    if (!product || !(await this.stores.isVisible(product.storeId))) {
      throw new DomainError('NOT_FOUND', 'PRODUCT_NOT_FOUND', 'This product is not available.');
    }
    const { storeId: _storeId, ...view } = product;
    return view;
  }
}
