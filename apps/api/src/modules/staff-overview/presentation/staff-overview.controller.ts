import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { STAFF_WORK } from '../../../platform/staff-work/staff-work.registry.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { StaffOverviewService } from '../application/staff-overview.service.js';

export class StaffWorkDto {
  @ApiProperty({ enum: STAFF_WORK }) key!: string;
  @ApiProperty({ description: 'Waiting, without what the caller proposed and may not decide' })
  count!: number;
  @ApiPropertyOptional({ description: 'How many of them are late, blocked or marked urgent' })
  urgent?: number;
}

export class OrderDayDto {
  @ApiProperty({ format: 'date', description: 'A calendar day on the market’s clock' })
  date!: string;
  @ApiProperty({ description: 'Orders placed that day, whatever became of them' }) placed!: number;
  @ApiProperty() completed!: number;
  @ApiProperty({ description: 'Rejected, expired, cancelled or not delivered' })
  unsuccessful!: number;
}

export class MarketOverviewDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ example: 'Asia/Aden' }) timezone!: string;
  @ApiProperty({ description: 'Orders placed and not finished yet, whatever the day' })
  open!: number;
  @ApiProperty({ description: 'Approved couriers who are available now' }) couriersOnline!: number;
  @ApiProperty({ type: [OrderDayDto], description: 'Seven days, oldest first; the last is today' })
  days!: OrderDayDto[];
}

export class StaffOverviewDto {
  @ApiProperty({ format: 'date-time' }) generatedAt!: string;
  @ApiProperty({ type: [StaffWorkDto], description: 'Only the work the caller may do' })
  work!: StaffWorkDto[];
  @ApiProperty({ type: [MarketOverviewDto] }) markets!: MarketOverviewDto[];
}

/** The console's first page (T-WEB-018). Counts only: no amounts, no names of people. */
@ApiTags('admin-overview')
@ApiErrorResponses(401, 403)
@Controller('admin/overview')
export class StaffOverviewController {
  constructor(private readonly overview: StaffOverviewService) {}

  @Get()
  @RequirePermissions(Permission.ORDERS_READ)
  @ApiOperation({ summary: 'Work waiting for the caller, and the orders of the last seven days' })
  @ApiEnvelopedResponse(StaffOverviewDto)
  get(@CurrentPrincipal() principal: Principal) {
    return this.overview.forStaff(principal);
  }
}
