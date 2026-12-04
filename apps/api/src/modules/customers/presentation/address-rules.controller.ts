import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { ADDRESS_FIELDS, addressRulesFor } from '../domain/address-fields.js';

export class AddressFieldRuleDto {
  @ApiProperty({ enum: ADDRESS_FIELDS }) name!: string;
  @ApiProperty() required!: boolean;
}

/** The address form of a country. Public, like coverage. */
@ApiTags('stores')
@Controller('address-rules')
@Public()
export class AddressRulesController {
  @Get(':country')
  @ApiOperation({ summary: 'Address fields a country shows and requires' })
  @ApiEnvelopedResponse(AddressFieldRuleDto, { isArray: true })
  get(@Param('country') country: string) {
    return addressRulesFor(country.toUpperCase());
  }
}
