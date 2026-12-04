import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { AddressService } from '../application/address.service.js';
import { AddressDto, CreateAddressDto, UpdateAddressDto } from './address.dto.js';

class DeletedDto {
  @ApiProperty({ enum: ['ok'] }) status!: 'ok';
}

/** The signed-in customer's own delivery addresses (T-USER-001). */
@ApiTags('me')
@ApiErrorResponses(401, 403)
@RequirePermissions(Permission.ADDRESSES_OWN)
@Controller('me/addresses')
export class AddressesController {
  constructor(private readonly addresses: AddressService) {}

  @Get()
  @ApiOperation({ summary: 'List saved addresses (default first)' })
  @ApiEnvelopedResponse(AddressDto, { isArray: true })
  list(@CurrentPrincipal() principal: Principal) {
    return this.addresses.list(principal.userId);
  }

  @Post()
  @ApiOperation({ summary: 'Save an address (map pin + description)' })
  @ApiEnvelopedResponse(AddressDto, { status: 201 })
  @ApiErrorResponses(400, 409, 422)
  create(@CurrentPrincipal() principal: Principal, @Body() body: CreateAddressDto) {
    return this.addresses.create(principal.userId, body);
  }

  @Get(':addressId')
  @ApiOperation({ summary: 'Get one of your addresses' })
  @ApiEnvelopedResponse(AddressDto)
  @ApiErrorResponses(404)
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('addressId', new ParseUUIDPipe()) addressId: string,
  ) {
    return this.addresses.get(principal.userId, addressId);
  }

  @Patch(':addressId')
  @ApiOperation({ summary: 'Edit an address (past orders keep their own snapshot)' })
  @ApiEnvelopedResponse(AddressDto)
  @ApiErrorResponses(400, 404, 409, 422)
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('addressId', new ParseUUIDPipe()) addressId: string,
    @Body() body: UpdateAddressDto,
  ) {
    return this.addresses.update(principal.userId, addressId, body);
  }

  @Post(':addressId/default')
  @HttpCode(200)
  @ApiOperation({ summary: 'Make this the default address' })
  @ApiEnvelopedResponse(AddressDto)
  @ApiErrorResponses(404)
  setDefault(
    @CurrentPrincipal() principal: Principal,
    @Param('addressId', new ParseUUIDPipe()) addressId: string,
  ) {
    return this.addresses.setDefault(principal.userId, addressId);
  }

  @Delete(':addressId')
  @ApiOperation({ summary: 'Delete an address (past orders are not affected)' })
  @ApiEnvelopedResponse(DeletedDto)
  @ApiErrorResponses(404)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param('addressId', new ParseUUIDPipe()) addressId: string,
  ) {
    await this.addresses.remove(principal.userId, addressId);
    return { status: 'ok' as const };
  }
}
