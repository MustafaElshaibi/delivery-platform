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
import {
  SalesCurrencyDto,
  SalesDayDto,
  SalesHourDto,
  SalesProductDto,
  SalesTotalsDto,
} from './sales.dto.js';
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
