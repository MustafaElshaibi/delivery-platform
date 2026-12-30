import { Controller, Get, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Permission, RequirePermissions } from '../../identity/identity.public.js';
import { StaffChoices } from '../application/staff-choices.service.js';

const OWNERS = ['MERCHANT', 'COURIER', 'CUSTOMER', 'EMPLOYEE'] as const;
const ACCOUNT_ROLES = ['CUSTOMER', 'STAFF'] as const;

class ChoicesQuery {
  @ApiPropertyOptional({
    description:
      'Part of a name. For people also the last 4 or more digits of the phone; at least 2 letters',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  q?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'The previous page’s `nextCursor`' })
  @IsOptional()
  @IsUUID()
  cursor?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Only this one: the name behind an id' })
  @IsOptional()
  @IsUUID()
  id?: string;
}
class MarketChoicesQuery extends ChoicesQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
}
class StoreChoicesQuery extends MarketChoicesQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() merchantId?: string;
}
class AccountChoicesQuery extends ChoicesQuery {
  @ApiPropertyOptional({ enum: ACCOUNT_ROLES, description: 'Everyone when absent' })
  @IsOptional()
  @IsIn(ACCOUNT_ROLES)
  role?: (typeof ACCOUNT_ROLES)[number];
}
class DeliveryChoicesQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() courierId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cursor?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() id?: string;
}
class LedgerPartyChoicesQuery extends ChoicesQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiProperty({ enum: OWNERS }) @IsIn(OWNERS) ownerType!: (typeof OWNERS)[number];
  @ApiPropertyOptional({ example: 'merchant_payable', description: 'Only owners of this account' })
  @IsOptional()
  @Matches(/^[a-z_]{1,64}$/)
  code?: string;
}

export class ChoiceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Tells two of one name apart: a city, a market, a merchant or a masked contact',
  })
  detail!: string | null;
  @ApiProperty({ type: String, nullable: true }) detailAr!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'ACTIVE' }) status!: string | null;
  @ApiProperty({ type: Date, nullable: true, description: 'Deliveries: when it was created' })
  at!: Date | null;
}
export class ChoicePageDto {
  @ApiProperty({ type: [ChoiceDto] }) items!: ChoiceDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as `cursor` for the next page; a page may be short while this is set',
  })
  nextCursor!: string | null;
}
export class LedgerAccountChoiceDto {
  @ApiProperty({ example: 'merchant_payable' }) code!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty({ enum: ['PLATFORM', ...OWNERS] }) ownerType!: string;
  @ApiProperty({ description: 'How many accounts of this code the market has' })
  accounts!: number;
}

/**
 * What staff can choose from (T-WEB-019), 50 a page, so that no page of the console asks for an
 * internal id. Read-only; each list needs the permission of the pages that use it.
 */
@ApiTags('admin-choices')
@ApiErrorResponses(400, 401, 403)
@Controller('admin/choices')
export class StaffChoicesController {
  constructor(private readonly choices: StaffChoices) {}

  @Get('merchants')
  @RequirePermissions(Permission.POLICIES_READ)
  @ApiOperation({ summary: 'Merchants, A to Z, with their market' })
  @ApiEnvelopedResponse(ChoicePageDto)
  merchants(@Query() query: MarketChoicesQuery) {
    return this.choices.merchantPage(query);
  }

  @Get('cities')
  @RequirePermissions(Permission.POLICIES_READ)
  @ApiOperation({ summary: 'Cities, A to Z, all in one page' })
  @ApiEnvelopedResponse(ChoicePageDto)
  cities(@Query() query: MarketChoicesQuery) {
    return this.choices.cityPage(query);
  }

  @Get('stores')
  @RequirePermissions(Permission.POLICIES_READ)
  @ApiOperation({ summary: 'Branches, A to Z, with their merchant' })
  @ApiEnvelopedResponse(ChoicePageDto)
  stores(@Query() query: StoreChoicesQuery) {
    return this.choices.storePage(query);
  }

  @Get('couriers')
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({ summary: 'Couriers, A to Z, with their city; no contact details' })
  @ApiEnvelopedResponse(ChoicePageDto)
  couriers(@Query() query: MarketChoicesQuery) {
    return this.choices.courierPage(query);
  }

  @Get('accounts')
  @RequirePermissions(Permission.USERS_READ)
  @ApiOperation({ summary: 'Accounts, A to Z, with a masked phone or email' })
  @ApiEnvelopedResponse(ChoicePageDto)
  accounts(@Query() query: AccountChoicesQuery) {
    return this.choices.accountPage(query);
  }

  @Get('deliveries')
  @RequirePermissions(Permission.COURIER_PAY_READ)
  @ApiOperation({ summary: 'Deliveries a courier was given, newest first, by order number' })
  @ApiEnvelopedResponse(ChoicePageDto)
  deliveries(@Query() query: DeliveryChoicesQuery) {
    return this.choices.deliveryPage(query);
  }

  @Get('ledger-accounts')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({ summary: 'The accounts used in a market’s ledger' })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(LedgerAccountChoiceDto, { isArray: true })
  ledgerAccounts(@Query('marketId', new ParseUUIDPipe()) marketId: string) {
    return this.choices.ledgerAccounts(marketId);
  }

  @Get('ledger-parties')
  @RequirePermissions(Permission.ACCOUNTING_READ, Permission.USERS_READ)
  @ApiOperation({
    summary: 'Merchants, couriers or customers with an account in a market’s ledger',
  })
  @ApiEnvelopedResponse(ChoicePageDto)
  ledgerParties(@Query() query: LedgerPartyChoicesQuery) {
    return this.choices.ledgerPartyPage(query);
  }
}
