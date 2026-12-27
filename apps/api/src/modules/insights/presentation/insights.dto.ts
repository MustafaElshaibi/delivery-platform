import { ApiProperty, ApiPropertyOptional, IntersectionType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { MAX_DAYS } from '../application/insights.service.js';
import {
  SalesCurrencyDto,
  SalesDayDto,
  SalesHourDto,
  SalesProductDto,
  SalesTotalsDto,
} from '../../ordering/ordering.public.js';
import { ReportFileQuery, ReportLanguageQuery } from '../../reporting/reporting.public.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class InsightsQueryDto {
  @ApiProperty({ format: 'uuid', description: 'One market: its amounts share a currency' })
  @IsUUID()
  marketId!: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: MAX_DAYS,
    description: 'The last so many days, today included, on the clock of the market or city',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_DAYS)
  days?: number;

  @ApiPropertyOptional({ format: 'date', description: 'Without `days`: the first day' })
  @IsOptional()
  @Matches(DATE)
  @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    format: 'date',
    description: 'Without `days`: the last day, today or earlier; at most 92 days',
  })
  @IsOptional()
  @Matches(DATE)
  @IsDateString({ strict: true })
  to?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only the branches in this city' })
  @IsOptional()
  @IsUUID()
  cityId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only this branch' })
  @IsOptional()
  @IsUUID()
  storeId?: string;
}

/** The same question, with the language of the report and, for a file, its format. */
export class InsightsPreviewQueryDto extends IntersectionType(
  InsightsQueryDto,
  ReportLanguageQuery,
) {}
export class InsightsFileQueryDto extends IntersectionType(InsightsQueryDto, ReportFileQuery) {}

class InsightsHeadDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ format: 'date' }) from!: string;
  @ApiProperty({ format: 'date' }) to!: string;
  @ApiProperty({ type: 'integer' }) days!: number;
  @ApiProperty({ example: 'Asia/Aden', description: 'The clock the days follow' })
  timezone!: string;
}

export class InsightsProductDto extends SalesProductDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, nullable: true }) storeNameAr!: string | null;
}

export class InsightsStoreDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, nullable: true }) storeNameAr!: string | null;
  @ApiProperty({ type: 'integer' }) placed!: number;
  @ApiProperty({ type: 'integer' }) delivered!: number;
  @ApiProperty({ type: 'integer', description: 'Rejected, or not answered in time' })
  lost!: number;
  @ApiProperty() salesMinor!: string;
}

export class InsightsClosureDto {
  @ApiProperty({ enum: ['REJECTED', 'EXPIRED', 'CANCELLED', 'FULFILLMENT_FAILED'] })
  status!: string;
  @ApiProperty({ example: 'OUT_OF_STOCK' }) reason!: string;
  @ApiProperty({ type: 'integer' }) count!: number;
}

export class InsightsCustomersDto {
  @ApiProperty({ type: 'integer', description: 'Customers who placed an order' }) total!: number;
  @ApiProperty({
    type: 'integer',
    description: 'Their first order in this market, city or branch falls in the period',
  })
  new!: number;
  @ApiProperty({ type: 'integer', description: 'They had ordered there before' })
  returning!: number;
  @ApiProperty({ type: 'integer', description: 'More than one order in the period' })
  repeat!: number;
}

export class InsightsCustomersBesideDto {
  @ApiProperty({ type: InsightsCustomersDto }) current!: InsightsCustomersDto;
  @ApiProperty({ type: InsightsCustomersDto }) previous!: InsightsCustomersDto;
}

export class InsightsSalesDto extends InsightsHeadDto {
  @ApiProperty({ type: SalesCurrencyDto }) currency!: SalesCurrencyDto;
  @ApiProperty({ type: SalesTotalsDto }) current!: SalesTotalsDto;
  @ApiProperty({
    type: SalesTotalsDto,
    description: 'As many days before, up to the same time of day',
  })
  previous!: SalesTotalsDto;
  @ApiProperty({ type: [SalesDayDto], description: 'Every day of the period, oldest first' })
  byDay!: SalesDayDto[];
  @ApiProperty({ type: [SalesHourDto], description: 'All 24 hours of the day' })
  byHour!: SalesHourDto[];
  @ApiProperty({ type: [InsightsProductDto], description: 'At most ten, most units first' })
  products!: InsightsProductDto[];
  @ApiProperty({ type: [InsightsStoreDto], description: 'At most ten, most sales first' })
  bestStores!: InsightsStoreDto[];
  @ApiProperty({ type: [InsightsStoreDto], description: 'At most ten, most lost orders first' })
  lostStores!: InsightsStoreDto[];
  @ApiProperty({ type: [InsightsClosureDto], description: 'Why orders ended without delivery' })
  closures!: InsightsClosureDto[];
  @ApiProperty({ type: InsightsCustomersBesideDto }) customers!: InsightsCustomersBesideDto;
}

export class InsightsDurationDto {
  @ApiProperty({ type: 'integer', description: 'How many were measured' }) count!: number;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Half took no longer' })
  medianSeconds!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Nine of ten took no longer' })
  p90Seconds!: number | null;
}

export class InsightsDeliveryTotalsDto {
  @ApiProperty({ type: 'integer', description: 'Created when the store accepted the order' })
  deliveries!: number;
  @ApiProperty({ type: 'integer' }) delivered!: number;
  @ApiProperty({ type: 'integer' }) failed!: number;
  @ApiProperty({ type: 'integer' }) cancelled!: number;
  @ApiProperty({ type: 'integer' }) open!: number;
  @ApiProperty({ type: 'integer', description: 'No courier took it in time; staff were asked' })
  escalated!: number;
  @ApiProperty({ type: 'integer', description: 'Offers made to couriers' }) offers!: number;
  @ApiProperty({ type: 'integer' }) accepted!: number;
  @ApiProperty({
    type: InsightsDurationDto,
    description: 'Placed to delivered, by the day it was placed; without orders for a later time',
  })
  doorToDoor!: InsightsDurationDto;
  @ApiProperty({ type: InsightsDurationDto, description: 'Search started to courier found' })
  search!: InsightsDurationDto;
  @ApiProperty({ type: InsightsDurationDto, description: 'Courier at the store to picked up' })
  storeWait!: InsightsDurationDto;
  @ApiProperty({ type: InsightsDurationDto, description: 'Picked up to delivered' })
  ride!: InsightsDurationDto;
}

export class InsightsRatingDto {
  @ApiProperty({ example: 4.6 }) average!: number;
  @ApiProperty({ type: 'integer' }) count!: number;
}

export class InsightsCourierDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: 'integer' }) delivered!: number;
  @ApiProperty({ type: 'integer' }) failed!: number;
  @ApiProperty({ type: 'integer' }) offers!: number;
  @ApiProperty({ type: 'integer' }) accepted!: number;
  @ApiProperty({ type: 'integer' }) declined!: number;
  @ApiProperty({ type: 'integer', description: 'The offer ran out without an answer' })
  unanswered!: number;
  @ApiProperty({ type: 'integer', nullable: true }) rideMedianSeconds!: number | null;
  @ApiPropertyOptional({
    type: InsightsRatingDto,
    nullable: true,
    description: 'Reviews written in the period; absent unless the caller has `reviews.read`',
  })
  rating?: InsightsRatingDto | null;
}

export class InsightsDeliveryDto extends InsightsHeadDto {
  @ApiProperty({ type: InsightsDeliveryTotalsDto }) current!: InsightsDeliveryTotalsDto;
  @ApiProperty({ type: InsightsDeliveryTotalsDto }) previous!: InsightsDeliveryTotalsDto;
  @ApiProperty({ type: 'integer', description: 'Couriers with an offer or a delivery' })
  courierCount!: number;
  @ApiProperty({ type: [InsightsCourierDto], description: 'At most fifty, most deliveries first' })
  couriers!: InsightsCourierDto[];
}
