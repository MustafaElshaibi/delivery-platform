import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, Max, Min, ValidateIf } from 'class-validator';

const REASONS = [
  'OFF_IN_MARKET',
  'STORE_TYPE_NOT_ALLOWED',
  'STOCK_COUNTED',
  'SWITCHED_OFF',
  'STORE_NOT_ACTIVE',
] as const;

/** A delivery window of an order for a later time, on the store's clock (T-ORDER-011). */
export class DeliveryWindowDto {
  @ApiProperty() startsAt!: Date;
  @ApiProperty() endsAt!: Date;
  @ApiProperty({ example: 'Asia/Aden', description: 'The store city’s time zone' })
  timeZone!: string;
  @ApiProperty({ example: '2026-12-26', description: 'In that time zone' }) localDate!: string;
  @ApiProperty({ example: '13:00' }) localStart!: string;
  @ApiProperty({ example: '14:00' }) localEnd!: string;
}

export class SetStoreLaterOrdersDto {
  @ApiPropertyOptional()
  @ValidateIf((_, v) => v !== undefined)
  @IsBoolean()
  enabled?: boolean;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Minutes, up to 24 hours (D-100); null: the market’s notice',
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(1)
  @Max(1440)
  minNoticeMinutes?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Orders per window (D-107); null: the market’s default',
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(1)
  @Max(500)
  ordersPerWindow?: number | null;
}

class MarketLaterOrdersDto {
  @ApiProperty() minNoticeMinutes!: number;
  @ApiProperty() ordersPerWindow!: number;
  @ApiProperty() daysAhead!: number;
  @ApiProperty() windowMinutes!: number;
}

export class StoreLaterOrdersDto {
  @ApiProperty({ description: 'The owner allows this kind of store in this market (D-102)' })
  allowed!: boolean;
  @ApiProperty({ description: 'The store’s own switch' }) enabled!: boolean;
  @ApiProperty({
    type: String,
    enum: REASONS,
    nullable: true,
    description: 'Why customers are offered no later time now; null when they are',
  })
  unavailableReason!: string | null;
  @ApiProperty({ type: Number, nullable: true }) minNoticeMinutes!: number | null;
  @ApiProperty({ type: Number, nullable: true }) ordersPerWindow!: number | null;
  @ApiProperty({ type: MarketLaterOrdersDto, description: 'The market’s values' })
  market!: MarketLaterOrdersDto;
}
