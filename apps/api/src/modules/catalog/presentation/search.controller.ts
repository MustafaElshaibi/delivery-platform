import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { readSearchTerms } from '../../../platform/database/search.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Paged } from '../../../platform/http/paging.js';
import { Public } from '../../../platform/http/public.decorator.js';
import {
  type FeedStoreView,
  PublicStoreDto,
  PublicStores,
  SEARCH_PAGE_MAX,
  StorePointQueryDto,
} from '../../merchants/merchants.public.js';
import { ProductSearch, type StoreProducts } from '../application/product-search.js';

export class SearchQueryDto extends StorePointQueryDto {
  @ApiProperty({
    description:
      '2 to 60 characters and at most 6 words after normalising (400 SEARCH_QUERY_INVALID). Every word must appear in the name of a store, or in the name or description of a product, in any order; %, _ and \\ are plain characters',
  })
  @IsString()
  @Length(1, 200)
  // PostgreSQL text holds no NUL.
  @Matches(/^\P{Cc}*$/u, { message: 'q must not hold control characters' })
  q!: string;
  @ApiPropertyOptional({ description: 'Store type code; an unknown one gives an empty list' })
  @IsOptional()
  @IsString()
  @Length(1, 32)
  type?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: SEARCH_PAGE_MAX })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SEARCH_PAGE_MAX)
  limit?: number;
  @ApiPropertyOptional({ description: '`meta.nextCursor` of the previous page, same search' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  cursor?: string;
}

export class SearchProductDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Only when the names alone do not match: why the product is listed',
  })
  description!: string | null;
  @ApiProperty({
    description: "Minor units of the branch's currency; with variants, the cheapest available",
  })
  priceMinor!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Public URL of the picture' })
  imageUrl!: string | null;
  @ApiProperty({ description: 'Listed, but not sold in the app (D-069): cannot be ordered' })
  requiresPrescription!: boolean;
  @ApiProperty({ description: 'False when every variant is sold out' }) available!: boolean;
}

export class SearchResultDto {
  @ApiProperty({ type: PublicStoreDto, description: 'The card of the store list' })
  store!: PublicStoreDto;
  @ApiProperty({
    type: [SearchProductDto],
    description: 'Up to 3 matching products, those matching by name first',
  })
  products!: SearchProductDto[];
  @ApiProperty({ description: 'More products of this branch match' }) moreProducts!: boolean;
}

/** Search across stores and products near the customer (T-CATALOG-006). Public. */
@ApiTags('stores')
@ApiErrorResponses(400, 409, 503)
@Controller('search')
@Public()
export class PublicSearchController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: PublicStores,
    private readonly products: ProductSearch,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Branches of the one market serving a point that match by name or sell a matching product, by the rules of GET /stores: open first, then quality of match (store name, product name, product description), then nearest, then id. Arabic spelling forms and letter case are ignored. 409 MARKET_AMBIGUOUS as GET /stores; 503 SEARCH_TIMEOUT',
  })
  @ApiEnvelopedResponse(SearchResultDto, { isArray: true, paged: 'opaque' })
  async find(@Query() query: SearchQueryDto) {
    const terms = await readSearchTerms(this.prisma, query.q);
    const page = await this.stores.search(
      { lat: query.lat, lng: query.lng },
      {
        terms,
        marketId: query.marketId,
        kind: query.type,
        limit: query.limit,
        cursor: query.cursor,
      },
      (db, storeIds) => this.products.storesSelling(db, storeIds, terms),
    );
    const found = await this.products.productsOf(
      page.items.map((s) => s.id),
      terms,
    );
    return new Paged(
      page.items.map((store) => result(store, found.get(store.id))),
      page.nextCursor,
    );
  }
}

function result(store: FeedStoreView, found: StoreProducts | undefined) {
  return { store, ...(found ?? { products: [], moreProducts: false }) };
}
