import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IDENTITY_CHECKS, type IdentityCheck } from '../application/admin-users.service.js';
import { ACCOUNT_ROLES, PLATFORM_ROLES } from '../domain/permissions.js';

const CLIENT_TYPES = ['CUSTOMER_APP', 'COURIER_APP', 'MERCHANT_WEB', 'ADMIN_WEB'] as const;
const ALL_ROLES = [...ACCOUNT_ROLES, ...PLATFORM_ROLES] as const;

// ── Requests ────────────────────────────────────────────────────────────────

export class RegisterCustomerDto {
  @ApiProperty({
    example: '+967771234567',
    description: 'E.164, or national together with phoneCountry',
  })
  @IsString()
  @Length(5, 32)
  phone!: string;

  // Length/strength rules come from the domain password policy (precise messages);
  // the DTO only bounds the input size.
  @ApiProperty({ minLength: 10, maxLength: 128 })
  @IsString()
  @Length(1, 256)
  password!: string;

  @ApiProperty({ example: 'Ahmed' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  displayName!: string;

  @ApiPropertyOptional({
    example: 'SA',
    description: 'Country the user selected for a national number (ISO 3166-1 alpha-2)',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  phoneCountry?: string;
}

export class LoginDto {
  @ApiProperty({ description: 'Phone for CUSTOMER_APP/COURIER_APP, email for web clients' })
  @IsString()
  @Length(3, 254)
  identifier!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 256)
  password!: string;

  @ApiProperty({ enum: CLIENT_TYPES })
  @IsIn(CLIENT_TYPES)
  clientType!: (typeof CLIENT_TYPES)[number];

  @ApiPropertyOptional({
    example: 'SA',
    description: 'Country the user selected for a national number (ISO 3166-1 alpha-2)',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  phoneCountry?: string;

  @ApiPropertyOptional({
    description:
      'The refresh token this client still holds. If it is valid and belongs to the same ' +
      'account and application, that session ends (ASVS 7.2.4).',
  })
  @IsOptional()
  @IsString()
  @Length(20, 200)
  presentRefreshToken?: string;
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  @Length(20, 200)
  refreshToken!: string;
}

export class PasswordResetRequestDto {
  @ApiProperty({ description: 'Phone number or email of the account' })
  @IsString()
  @Length(3, 254)
  identifier!: string;

  @ApiPropertyOptional({
    example: 'SA',
    description: 'Country the user selected for a national number (ISO 3166-1 alpha-2)',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  phoneCountry?: string;
}

export class PasswordResetConfirmDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  requestId!: string;

  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/)
  code!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 256)
  newPassword!: string;
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  @Length(1, 256)
  currentPassword!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 256)
  newPassword!: string;
}

export class UpdateProfileDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  displayName!: string;
}

export class ChangeIdentifierDto {
  @ApiProperty({ description: 'The new phone number or email' })
  @IsString()
  @Length(3, 254)
  value!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 256)
  currentPassword!: string;

  @ApiPropertyOptional({
    example: 'SA',
    description: 'Country the user selected for a national number (ISO 3166-1 alpha-2)',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  phoneCountry?: string;
}

export class ConfirmCodeDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/)
  code!: string;
}

export class MfaCodeDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/)
  code!: string;
}

export class ActivateMfaDto extends MfaCodeDto {
  @ApiPropertyOptional({
    description: 'Also end every other session of the account (ASVS 7.4.3)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  endOtherSessions?: boolean;
}

export class MfaVerifyDto {
  @ApiPropertyOptional({ example: '123456' })
  @IsOptional()
  @Matches(/^\d{6}$/)
  code?: string;

  // The short form is that of codes issued before D-117; they stay usable until replaced.
  @ApiPropertyOptional({ example: 'a1b2-c3d4-e5f6-a7b8-c9d0-e1f2-a3b4' })
  @IsOptional()
  @Matches(/^(?:[0-9a-f]{4}(?:-[0-9a-f]{4}){6}|[0-9a-f]{5}-[0-9a-f]{5})$/i)
  recoveryCode?: string;
}

export class StepUpDto extends MfaVerifyDto {
  @ApiPropertyOptional({ description: 'Only for accounts without MFA' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  password?: string;
}

export class CreateStaffDto {
  @ApiProperty()
  @IsString()
  @Length(3, 254)
  email!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  displayName!: string;

  @ApiProperty({ enum: PLATFORM_ROLES })
  @IsIn(PLATFORM_ROLES)
  role!: (typeof PLATFORM_ROLES)[number];
}

export class SuspendUserDto {
  @ApiProperty({ example: 'Fraud investigation #123' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class EndSessionsDto {
  @ApiProperty({ example: 'Lost laptop, ticket #123' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class ResetMfaDto {
  @ApiProperty({
    example: 'Phone with the authenticator was lost, ticket #123',
    description: 'No identity document numbers',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiProperty({ enum: IDENTITY_CHECKS, description: 'How identity was checked' })
  @IsIn(IDENTITY_CHECKS)
  identityCheck!: IdentityCheck;
}

export class GrantRoleDto {
  @ApiProperty({ enum: ALL_ROLES })
  @IsIn(ALL_ROLES)
  role!: (typeof ALL_ROLES)[number];
}

// ── Responses ───────────────────────────────────────────────────────────────

export class TokensResponseDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ description: 'Seconds' }) accessTokenExpiresIn!: number;
  @ApiProperty({ description: 'Opaque, single use; store in secure storage' })
  refreshToken!: string;
  @ApiProperty({ format: 'uuid' }) sessionId!: string;
  @ApiProperty({ enum: ['SATISFIED', 'PENDING_VERIFICATION', 'ENROLLMENT_REQUIRED'] })
  mfa!: string;
}

export class RegisterResponseDto extends TokensResponseDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ format: 'uuid', description: 'Challenge to confirm with the SMS code' })
  phoneVerificationId!: string;
}

export class RequestIdResponseDto {
  @ApiProperty({ format: 'uuid' }) requestId!: string;
}

export class ChallengeResponseDto {
  @ApiProperty({ format: 'uuid' }) challengeId!: string;
}

export class StatusResponseDto {
  @ApiProperty({ example: 'ok' }) status!: string;
}

export class ProfileDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty() phoneVerified!: boolean;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty({ enum: ALL_ROLES, isArray: true }) roles!: string[];
  @ApiProperty() mfaEnabled!: boolean;
}

/** The caller's own profile, plus effective permissions computed by the server (for UI only;
 * the API enforces every permission itself). */
export class MeDto extends ProfileDto {
  @ApiProperty({ type: [String], example: ['users.read'] }) permissions!: string[];
  @ApiProperty({
    enum: ['SATISFIED', 'PENDING_VERIFICATION', 'ENROLLMENT_REQUIRED'],
    description: 'This session',
  })
  mfaState!: string;
  @ApiProperty({ description: 'Staff and merchant owners must keep a second factor' })
  mfaRequired!: boolean;
}

export class SessionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: CLIENT_TYPES }) clientType!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() lastRefreshedAt!: Date;
  @ApiProperty({ type: String, nullable: true }) userAgent!: string | null;
  @ApiProperty() current!: boolean;
}

export class MfaEnrollmentDto {
  @ApiProperty({ description: 'otpauth:// URI for authenticator apps (QR code)' })
  otpauthUri!: string;
  @ApiProperty({ description: 'Base32 secret for manual entry' }) secret!: string;
}

export class RecoveryCodesDto {
  @ApiProperty({ type: [String], description: 'Shown once; store safely' })
  recoveryCodes!: string[];
}

export class AdminUserDto extends ProfileDto {
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] }) status!: string;
  @ApiProperty() locked!: boolean;
  @ApiProperty() createdAt!: Date;
}

export class UserIdResponseDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
}
