import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { PHONE_COUNTRIES } from '../domain/phone-countries.js';

export class PhoneCountryDto {
  @ApiProperty({ example: 'YE' }) code!: string;
  @ApiProperty({ example: '967' }) dialCode!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
}

/** The country choices of every phone entry. Public: needed before sign-in. */
@ApiTags('auth')
@Controller('phone-countries')
@Public()
export class PhoneCountriesController {
  @Get()
  @ApiOperation({ summary: 'Countries a phone number can be entered for' })
  @ApiEnvelopedResponse(PhoneCountryDto, { isArray: true })
  list() {
    return PHONE_COUNTRIES;
  }
}
