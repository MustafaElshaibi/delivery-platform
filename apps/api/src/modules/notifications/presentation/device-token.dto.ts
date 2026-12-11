import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

const PLATFORMS = ['ANDROID', 'IOS', 'WEB'] as const;
const TOKEN = /^[A-Za-z0-9_:\-.]+$/;

export class RegisterDeviceTokenDto {
  @ApiProperty({
    minLength: 20,
    maxLength: 4096,
    description: 'The push token of this installation (a secret)',
  })
  @IsString()
  @Length(20, 4096)
  @Matches(TOKEN)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  token!: string;

  @ApiProperty({ enum: PLATFORMS })
  @IsIn(PLATFORMS)
  platform!: (typeof PLATFORMS)[number];

  @ApiPropertyOptional({ example: 'ar', description: 'Language of the push text (`ar` or `en`)' })
  @IsOptional()
  @IsString()
  @Length(2, 10)
  locale?: string;
}

export class RefreshDeviceTokenDto {
  @ApiProperty({ minLength: 20, maxLength: 4096, description: 'The new push token (a secret)' })
  @IsString()
  @Length(20, 4096)
  @Matches(TOKEN)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  token!: string;
}

export class DeviceTokenDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['CUSTOMER_APP', 'COURIER_APP', 'MERCHANT_WEB', 'ADMIN_WEB'] }) app!: string;
  @ApiProperty({ enum: PLATFORMS }) platform!: string;
  @ApiProperty() locale!: string;
  @ApiProperty({
    description: 'The last characters of the token, to tell devices apart; never the token',
    example: '…a1b2c3',
  })
  tokenHint!: string;
  @ApiProperty() lastSeenAt!: Date;
}

export class DeviceTokenListDto {
  @ApiProperty({ type: [DeviceTokenDto] }) items!: DeviceTokenDto[];
}

export class RevokedDto {
  @ApiProperty({ enum: ['ok'] }) status!: 'ok';
}
