import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { StoreSales } from '../application/store-sales.js';
import { REJECT_REASONS } from '../application/order-actions.js';
import { SALES_PERIODS, type SalesPeriod } from '../domain/sales-period.js';

export class StoreSalesQueryDto {
  @ApiProperty({
    type: 'integer',
    enum: SALES_PERIODS,
    description: 'Calendar days of the branch, today included',
  })
  @Type(() => Number)
  @IsIn(SALES_PERIODS)
  days!: SalesPeriod;
}

class SalesCurrencyDto {
  @ApiProperty({ example: 'YER' }) code!: string;
  @ApiProperty({ type: 'integer' }) exponent!: number;
}

export class SalesTotalsDto {
  @ApiProperty({ type: 'integer', description: 'Orders placed, whatever became of them' })
  placed!: number;
  @ApiProperty({ type: 'integer' }) delivered!: number;
  @ApiProperty({ type: 'integer', description: 'The store said no' }) rejected!: number;
  @ApiProperty({ type: 'integer', description: 'The store did not answer in time' })
  unanswered!: number;
  @ApiProperty({ type: 'integer' }) cancelled!: number;
  @ApiProperty({ type: 'integer', description: 'The courier could not deliver it' })
  notDelivered!: number;
  @ApiProperty({ type: 'integer', description: 'Still under way' }) open!: number;
  @ApiProperty({
    description:
      'Goods of delivered orders after the store’s own offers; without delivery fees, commission and later refunds',
  })
  salesMinor!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Null without a delivered order' })
  averageOrderMinor!: string | null;
  @ApiProperty({ description: 'What the store’s own offers took off delivered orders' })
  ownOffersMinor!: string;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Average, placed to accepted' })
  answerSeconds!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Average, started to ready' })
  prepareSeconds!: number | null;
}

export class SalesDayDto {
  @ApiProperty({ format: 'date', description: 'A calendar day on the branch’s clock' })
  date!: string;
  @ApiProperty({ type: 'integer' }) placed!: number;
  @ApiProperty({ type: 'integer' }) delivered!: number;
  @ApiProperty() salesMinor!: string;
}

export class SalesHourDto {
  @ApiProperty({ type: 'integer', minimum: 0, maximum: 23 }) hour!: number;
  @ApiProperty({ type: 'integer' }) placed!: number;
}

export class SalesProductDto {
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: 'integer', description: 'Units in delivered orders' }) quantity!: number;
  @ApiProperty() salesMinor!: string;
}

export class SalesRejectionDto {
  @ApiProperty({ enum: REJECT_REASONS }) reason!: string;
  @ApiProperty({ type: 'integer' }) count!: number;
}

export class StoreSalesDto {
  @ApiProperty({ type: 'integer', enum: SALES_PERIODS }) days!: number;
  @ApiProperty({ example: 'Asia/Aden' }) timezone!: string;
  @ApiProperty({ type: SalesCurrencyDto }) currency!: SalesCurrencyDto;
  @ApiProperty({ type: SalesTotalsDto }) current!: SalesTotalsDto;
  @ApiProperty({
    type: SalesTotalsDto,
    description: 'As many days before, up to the same time of day',
  })
  previous!: SalesTotalsDto;
  @ApiProperty({ type: [SalesDayDto], description: 'Oldest first; the last one is today' })
  byDay!: SalesDayDto[];
  @ApiProperty({ type: [SalesHourDto], description: 'All 24 hours of the day' })
  byHour!: SalesHourDto[];
  @ApiProperty({ type: [SalesProductDto], description: 'At most ten, most units first' })
  products!: SalesProductDto[];
  @ApiProperty({ type: [SalesRejectionDto] }) rejections!: SalesRejectionDto[];
}

/** A branch's sales for its owner and managers (`sales.view`). Read only, no customer data. */
@ApiTags('merchant-portal')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('merchant/stores/:storeId/sales')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class StoreSalesController {
  constructor(private readonly sales: StoreSales) {}

  @Get()
  @ApiOperation({
    summary:
      'Sales, orders, best products and busy hours of one of my branches, beside the period before',
  })
  @ApiEnvelopedResponse(StoreSalesDto)
  get(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() query: StoreSalesQueryDto,
  ) {
    return this.sales.forMember(p, storeId, query.days);
  }
}
