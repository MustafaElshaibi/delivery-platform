import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { STORE_TYPE_CODE } from '../domain/store-types.js';
import { StoreTypeSummaryDto } from './store-type.dto.js';

const MERCHANT_ROLES = ['OWNER', 'MANAGER', 'STAFF'] as const;
const MERCHANT_STATUSES = ['PENDING_REVIEW', 'ACTIVE', 'SUSPENDED', 'REJECTED'] as const;
const STORE_STATUSES = ['ACTIVE', 'PAUSED', 'CLOSED', 'SUSPENDED'] as const;
const DELIVERY_MODES = ['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] as const;
const INVENTORY_MODES = ['AVAILABILITY_ONLY', 'TRACKED'] as const;
const HHMM = /^([01][0-9]|2[0-4]):[0-5][0-9]$/;

// ── Requests ────────────────────────────────────────────────────────────────

export class CreateMerchantDto {
  @ApiProperty({ example: 'Al-Saeed Restaurants' }) @IsString() @Length(1, 150) name!: string;
  @ApiPropertyOptional({ type: String, example: 'مطاعم السعيد', nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 150)
  nameAr?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsEmail() contactEmail?:
    string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(5, 32)
  contactPhone?: string | null;
  @ApiProperty({ format: 'uuid', description: 'Settlement market (D-004)' })
  @IsUUID()
  marketId!: string;
}

export class MerchantStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED', 'REJECTED'] })
  @IsIn(['ACTIVE', 'SUSPENDED', 'REJECTED'])
  status!: 'ACTIVE' | 'SUSPENDED' | 'REJECTED';
  @ApiProperty() @IsString() @Length(3, 500) reason!: string;
}

export class StoreLocationDto {
  @ApiProperty({ example: 12.7797 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;
  @ApiProperty({ example: 45.0367 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;
}

export class CreateStoreDto {
  @ApiProperty() @IsString() @Length(1, 150) name!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 150)
  nameAr?: string | null;
  @ApiProperty({
    example: 'RESTAURANT',
    description: "An active store type enabled in the merchant's market (GET /admin/store-types)",
  })
  @IsString()
  @Matches(STORE_TYPE_CODE)
  kind!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() cityId!: string;
  @ApiProperty() @IsString() @Length(5, 500) addressText!: string;
  @ApiProperty({ type: StoreLocationDto })
  @ValidateNested()
  @Type(() => StoreLocationDto)
  location!: StoreLocationDto;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(5, 32)
  phone?: string | null;
  @ApiProperty({ enum: DELIVERY_MODES })
  @IsIn(DELIVERY_MODES)
  deliveryMode!: (typeof DELIVERY_MODES)[number];
  @ApiPropertyOptional({
    enum: INVENTORY_MODES,
    description: "Default: the store type's (D-010)",
  })
  @IsOptional()
  @IsIn(INVENTORY_MODES)
  inventoryMode?: (typeof INVENTORY_MODES)[number];
  @ApiProperty({ example: 20 }) @IsInt() @Min(1) @Max(240) prepTimeMinutes!: number;
}

export class AdminStoreSettingsDto {
  @ApiPropertyOptional({ enum: DELIVERY_MODES })
  @IsOptional()
  @IsIn(DELIVERY_MODES)
  deliveryMode?: (typeof DELIVERY_MODES)[number];
}

export class InventoryModeDto {
  @ApiProperty({ enum: INVENTORY_MODES })
  @IsIn(INVENTORY_MODES)
  inventoryMode!: (typeof INVENTORY_MODES)[number];
}

const COVERAGE_MODES = ['CITY_WIDE', 'SELECTED_AREAS'] as const;

export class SetStoreCoverageDto {
  @ApiProperty({
    enum: COVERAGE_MODES,
    description:
      'CITY_WIDE: every active area of the branch city minus excludedAreaIds. SELECTED_AREAS: only includedAreaIds.',
  })
  @IsIn(COVERAGE_MODES)
  mode!: (typeof COVERAGE_MODES)[number];
  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'SELECTED_AREAS only' })
  @IsOptional()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  includedAreaIds?: string[];
  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'CITY_WIDE only' })
  @IsOptional()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  excludedAreaIds?: string[];
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 100,
    maximum: 100000,
    description:
      'Straight-line limit from the branch in metres, on top of the areas; null for none',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(100)
  @Max(100000)
  maxDistanceMeters?: number | null;
  @ApiProperty({ description: 'Why (kept in the audit log)' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class StoreCoverageAreaDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Inactive areas serve once Operations activate them' })
  active!: boolean;
  @ApiProperty({ enum: ['INCLUDE', 'EXCLUDE'] }) kind!: 'INCLUDE' | 'EXCLUDE';
}

export class StoreCoverageDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty({ enum: COVERAGE_MODES }) mode!: string;
  @ApiProperty({ type: [String] }) includedAreaIds!: string[];
  @ApiProperty({ type: [String] }) excludedAreaIds!: string[];
  @ApiProperty({ type: Number, nullable: true }) maxDistanceMeters!: number | null;
  @ApiProperty({ type: [StoreCoverageAreaDto] }) areas!: StoreCoverageAreaDto[];
  @ApiProperty({ description: 'False when the branch serves nobody (it cannot be opened)' })
  servesAnyone!: boolean;
}

export class CoverageMapAreaDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() active!: boolean;
  @ApiProperty({ description: 'The branch delivers here (within its distance limit)' })
  served!: boolean;
  @ApiProperty({
    type: 'object',
    description: 'GeoJSON MultiPolygon, positions [lng, lat]',
    additionalProperties: true,
  })
  boundary!: Record<string, unknown>;
}

export class StoreCoverageMapDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ format: 'uuid', description: 'Whose map to draw it on (GET /maps/tiles)' })
  cityId!: string;
  @ApiProperty({ type: StoreLocationDto }) location!: StoreLocationDto;
  @ApiProperty({ type: Number, nullable: true, description: 'Straight line from the branch' })
  maxDistanceMeters!: number | null;
  @ApiProperty({ type: CoverageMapAreaDto, isArray: true, description: 'Of the branch city' })
  areas!: CoverageMapAreaDto[];
}

export class StoreSuspensionDto {
  @ApiProperty() @IsBoolean() suspended!: boolean;
  @ApiProperty() @IsString() @Length(3, 300) reason!: string;
}

export class InvitationDto {
  @ApiProperty({ example: 'owner@example.com' }) @IsEmail() email!: string;
  @ApiProperty({ enum: MERCHANT_ROLES })
  @IsIn(MERCHANT_ROLES)
  role!: (typeof MERCHANT_ROLES)[number];
  @ApiPropertyOptional({ description: 'OWNER always covers all branches' })
  @IsOptional()
  @IsBoolean()
  allBranches?: boolean;
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { each: true })
  @ArrayMaxSize(100)
  storeIds?: string[];
}

export class MerchantStoreSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 150) name?: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 150)
  nameAr?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(5, 32)
  phone?: string | null;
  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(240)
  prepTimeMinutes?: number;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '150000',
    description: 'Minor units',
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @Matches(/^[0-9]{1,16}$/)
  minimumOrderMinor?: string | null;
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'A finished STORE_LOGO file you uploaded; null removes the logo',
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUUID()
  logoFileId?: string | null;
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'A finished STORE_COVER file you uploaded; null removes the cover',
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUUID()
  coverFileId?: string | null;
}

export class StorePictureRemovalDto {
  @ApiProperty({ format: 'uuid', description: 'The picture you looked at' })
  @IsUUID()
  fileId!: string;
  @ApiProperty() @IsString() @Length(3, 300) reason!: string;
}

export class StoreStatusChangeDto {
  @ApiProperty({ enum: ['ACTIVE', 'PAUSED'] }) @IsIn(['ACTIVE', 'PAUSED']) status!:
    'ACTIVE' | 'PAUSED';
}

export class HoursIntervalDto {
  @ApiProperty({ minimum: 0, maximum: 6, description: '0 = Sunday' })
  @IsInt()
  @Min(0)
  @Max(6)
  dayOfWeek!: number;
  @ApiProperty({ example: '10:00' }) @Matches(HHMM) opens!: string;
  @ApiProperty({ example: '23:00', description: 'At or before opens = past midnight' })
  @Matches(HHMM)
  closes!: string;
}

export class HoursDto {
  @ApiProperty({ type: [HoursIntervalDto] })
  @ValidateNested({ each: true })
  @Type(() => HoursIntervalDto)
  @ArrayMaxSize(28)
  intervals!: HoursIntervalDto[];
}

export class ClosureDto {
  @ApiProperty() @IsDateString() startsAt!: string;
  @ApiProperty() @IsDateString() endsAt!: string;
  @ApiProperty() @IsString() @Length(1, 300) reason!: string;
}

export class BusyDto {
  @ApiProperty({ type: Number, nullable: true, description: '5–240 minutes; null ends busy mode' })
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(5)
  @Max(240)
  minutes!: number | null;
}

export class AcceptInvitationDto {
  @ApiProperty() @IsString() @Length(20, 200) token!: string;
  @ApiProperty() @IsString() @Length(1, 200) password!: string;
  @ApiProperty() @IsString() @Length(1, 80) displayName!: string;
}

export class AcceptInvitationSignedInDto {
  @ApiProperty() @IsString() @Length(20, 200) token!: string;
}

/** T-AUTH-019 step 1: the password of the existing account that holds the invited email. */
export class InvitationCodeRequestDto {
  @ApiProperty() @IsString() @Length(20, 200) token!: string;
  @ApiProperty() @IsString() @Length(1, 200) password!: string;
}

/** T-AUTH-019 step 2: the code sent to the invited email. */
export class AcceptInvitationExistingDto {
  @ApiProperty() @IsString() @Length(20, 200) token!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() challengeId!: string;
  @ApiProperty({ example: '123456' }) @Matches(/^\d{6}$/) code!: string;
}

// ── Responses ───────────────────────────────────────────────────────────────

export class StoreHoursDto {
  @ApiProperty() dayOfWeek!: number;
  @ApiProperty() opens!: string;
  @ApiProperty() closes!: string;
}

export class StoreClosureViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() startsAt!: Date;
  @ApiProperty() endsAt!: Date;
  @ApiProperty() reason!: string;
}

export class StoreCurrencyDto {
  @ApiProperty({ example: 'YER' }) code!: string;
  @ApiProperty({ example: 2, description: 'Minor units per major unit = 10^exponent' })
  exponent!: number;
}

export class OpenNowDto {
  @ApiProperty() open!: boolean;
  @ApiProperty({
    enum: [
      'OPEN',
      'MERCHANT_NOT_ACTIVE',
      'STORE_NOT_ACTIVE',
      'TEMPORARILY_CLOSED',
      'BUSY',
      'OUTSIDE_HOURS',
    ],
  })
  reason!: string;
}

export class StoreDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty() timezone!: string;
  @ApiProperty({ type: StoreCurrencyDto }) currency!: StoreCurrencyDto;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ description: 'Store type code' }) kind!: string;
  @ApiProperty({ type: StoreTypeSummaryDto }) type!: StoreTypeSummaryDto;
  @ApiProperty() addressText!: string;
  @ApiProperty({ type: StoreLocationDto }) location!: StoreLocationDto;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ enum: STORE_STATUSES }) status!: string;
  @ApiProperty({ enum: DELIVERY_MODES }) deliveryMode!: string;
  @ApiProperty({ enum: INVENTORY_MODES }) inventoryMode!: string;
  @ApiProperty() prepTimeMinutes!: number;
  @ApiProperty({ type: String, nullable: true }) minimumOrderMinor!: string | null;
  @ApiProperty({ type: Date, nullable: true }) busyUntil!: Date | null;
  @ApiProperty({ type: [StoreHoursDto] }) hours!: StoreHoursDto[];
  @ApiProperty({ type: [StoreClosureViewDto] }) closures!: StoreClosureViewDto[];
  @ApiProperty({ type: OpenNowDto }) openNow!: OpenNowDto;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) logoFileId!: string | null;
  @ApiProperty({ type: String, nullable: true }) logoUrl!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) coverFileId!: string | null;
  @ApiProperty({ type: String, nullable: true }) coverUrl!: string | null;
}

export class MemberDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ enum: MERCHANT_ROLES }) role!: string;
  @ApiProperty() allBranches!: boolean;
  @ApiProperty({ type: [String] }) storeIds!: string[];
}

export class PendingInvitationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ enum: MERCHANT_ROLES }) role!: string;
  @ApiProperty() allBranches!: boolean;
  @ApiProperty({ type: [String] }) storeIds!: string[];
  @ApiProperty() expiresAt!: Date;
}

export class InvitationIssuedDto {
  @ApiProperty({ format: 'uuid' }) invitationId!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ enum: MERCHANT_ROLES }) role!: string;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty({ description: 'One-time token, shown only in this response' }) token!: string;
}

export class MerchantSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ enum: MERCHANT_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() storeCount!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ description: 'Added by its owner through "Add your store"' })
  fromApplication!: boolean;
}

export class MerchantDetailDto extends MerchantSummaryDto {
  @ApiProperty({ type: String, nullable: true }) contactEmail!: string | null;
  @ApiProperty({ type: String, nullable: true }) contactPhone!: string | null;
  @ApiProperty({ type: String, nullable: true }) statusReason!: string | null;
  @ApiProperty({ type: [StoreDto] }) stores!: StoreDto[];
  @ApiProperty({ type: [MemberDto] }) members!: MemberDto[];
  @ApiProperty({ type: [PendingInvitationDto] }) pendingInvitations!: PendingInvitationDto[];
}

export class MembershipDto {
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty() merchantName!: string;
  @ApiProperty({ enum: MERCHANT_STATUSES }) merchantStatus!: string;
  @ApiProperty({ enum: MERCHANT_ROLES }) role!: string;
  @ApiProperty({ type: [String] }) capabilities!: string[];
  @ApiProperty() allBranches!: boolean;
  @ApiProperty({ type: [StoreDto] }) stores!: StoreDto[];
}

export class AcceptedInvitationDto {
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
}

export class InvitationCodeSentDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Confirm with the code sent to the invited email (valid 10 minutes, 5 tries)',
  })
  challengeId!: string;
}

/** About when an order arrives (D-175). */
export class ArrivalRangeDto {
  @ApiProperty({ example: 35, description: "Minutes, counted from the store's acceptance" })
  fromMinutes!: number;
  @ApiProperty({ example: 45 }) toMinutes!: number;
}

export class StoreRatingDto {
  @ApiProperty({ description: 'One decimal, rounded half up', example: '4.3' }) average!: string;
  @ApiProperty() count!: number;
}
