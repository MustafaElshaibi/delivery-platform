import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { OwnChangeService } from '../application/own-change.service.js';

export class DeclareOwnChangeDto {
  @ApiProperty({
    example: '500000',
    description: 'Your own change money, in minor units (may be 0)',
  })
  @Matches(/^(0|[1-9][0-9]{0,15})$/)
  amountMinor!: string;
}

export class OwnChangeDto {
  @ApiProperty({ type: String, nullable: true, description: 'Null: not used in this market' })
  maximumMinor!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2 }) currencyExponent!: number;
  @ApiProperty({ example: '2026-12-24', description: "The market's local day" })
  businessDate!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Latest declaration of that day' })
  declaredMinor!: string | null;
  @ApiProperty({ type: Date, nullable: true }) declaredAt!: Date | null;
}

/** The signed-in courier's own change money (D-074f). Never platform cash. */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 422)
@Controller('courier/me/own-change')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierOwnChangeController {
  constructor(private readonly ownChange: OwnChangeService) {}

  @Get()
  @ApiOperation({
    summary: 'What I declared today, or null when the market does not use it (or I am not asked)',
  })
  @ApiEnvelopedResponse(OwnChangeDto, { nullable: true })
  mine(@CurrentPrincipal() p: Principal) {
    return this.ownChange.mine(p.userId);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Declare the change money I carry today; the latest counts (422 OWN_CHANGE_NOT_ENABLED, OWN_CHANGE_TOO_HIGH, OWN_CHANGE_PLATFORM_ONLY). Never blocks going on duty.',
  })
  @ApiEnvelopedResponse(OwnChangeDto)
  declare(@CurrentPrincipal() p: Principal, @Body() body: DeclareOwnChangeDto) {
    return this.ownChange.declare(p.userId, body.amountMinor);
  }
}

/** For Finance, next to the courier's cash and clearly apart from it. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/couriers/:courierId/own-change')
export class AdminOwnChangeController {
  constructor(private readonly ownChange: OwnChangeService) {}

  @Get()
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({
    summary: "The courier's own change money as declared today (null for merchant couriers)",
  })
  @ApiEnvelopedResponse(OwnChangeDto, { nullable: true })
  view(@Param('courierId', new ParseUUIDPipe()) courierId: string) {
    return this.ownChange.ofCourier(courierId);
  }
}
