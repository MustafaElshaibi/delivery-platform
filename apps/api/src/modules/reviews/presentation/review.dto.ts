import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { StoreRatingDto } from '../../merchants/merchants.public.js';
import { COMMENT_MAX, RATING_MAX, RATING_MIN } from '../domain/review-rules.js';

const BLOCKS = [
  'REVIEWS_DISABLED',
  'REVIEW_ORDER_NOT_COMPLETED',
  'REVIEW_ORDER_NOT_DELIVERED',
  'REVIEW_WINDOW_CLOSED',
  'REVIEW_EDIT_WINDOW_CLOSED',
  'REVIEW_HIDDEN',
];
const rating = { type: 'integer' as const, minimum: RATING_MIN, maximum: RATING_MAX };

// ── Customer ────────────────────────────────────────────────────────────────

export class PutReviewDto {
  @ApiProperty(rating)
  @IsInt()
  @Min(RATING_MIN)
  @Max(RATING_MAX)
  storeRating!: number;

  @ApiPropertyOptional({
    ...rating,
    nullable: true,
    description: 'Only when a courier delivered the order. Visible to staff only.',
  })
  @IsOptional()
  @IsInt()
  @Min(RATING_MIN)
  @Max(RATING_MAX)
  courierRating?: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: COMMENT_MAX,
    description: 'Plain text; trimmed, blank means none; control characters are refused',
  })
  @IsOptional()
  @IsString()
  // A generous transport limit; the rule (1000 characters) is checked in the domain.
  @MaxLength(COMMENT_MAX * 2)
  comment?: string | null;
}

export class OwnReviewDto {
  @ApiProperty(rating) storeRating!: number;
  @ApiProperty({ ...rating, nullable: true }) courierRating!: number | null;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ format: 'date-time' }) editableUntil!: string;
  @ApiProperty({ description: 'Hidden by staff: out of the branch’s rating' }) hidden!: boolean;
}

export class OwnReviewStateDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() canReview!: boolean;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty({ description: 'A courier delivered the order, so the courier can be rated' })
  canRateCourier!: boolean;
  @ApiProperty({ type: String, enum: BLOCKS, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewUntil!: string | null;
  @ApiProperty({ type: OwnReviewDto, nullable: true }) review!: OwnReviewDto | null;
}

// ── Public ──────────────────────────────────────────────────────────────────

export class PublicCommentDto {
  @ApiProperty() comment!: string;
  @ApiProperty({ format: 'date' }) date!: string;
}

export class PublicReviewsDto {
  @ApiProperty({ type: StoreRatingDto, nullable: true }) rating!: StoreRatingDto | null;
  @ApiProperty({
    type: [PublicCommentDto],
    description: 'Newest 20; empty unless the policy allows public comments. No author.',
  })
  comments!: PublicCommentDto[];
}

// ── Merchant and staff ──────────────────────────────────────────────────────

export class ReviewPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The previous page’s `nextCursor`' })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class MerchantReviewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty(rating) storeRating!: number;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
  @ApiProperty() edited!: boolean;
}

export class MerchantReviewPageDto {
  @ApiProperty({ type: [MerchantReviewDto] }) items!: MerchantReviewDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) nextCursor!: string | null;
  @ApiProperty({ type: StoreRatingDto, nullable: true }) rating!: StoreRatingDto | null;
}

export class AdminReviewsQueryDto extends ReviewPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() storeId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;

  @ApiPropertyOptional({ ...rating, description: 'Store rating' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(RATING_MIN)
  @Max(RATING_MAX)
  rating?: number;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  // Only the two words; anything else fails the boolean check.
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  hidden?: boolean;
}

export class AdminReviewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty(rating) storeRating!: number;
  @ApiProperty({ ...rating, nullable: true }) courierRating!: number | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty({ type: String, nullable: true }) courierName!: string | null;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
  @ApiProperty() edited!: boolean;
  @ApiProperty({ type: Date, nullable: true }) hiddenAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) hiddenByName!: string | null;
  @ApiProperty({ type: String, nullable: true }) hiddenReason!: string | null;
}

export class AdminReviewPageDto {
  @ApiProperty({ type: [AdminReviewDto] }) items!: AdminReviewDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) nextCursor!: string | null;
}

export class ModerateReviewDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Why (audited)' })
  @IsString()
  @MaxLength(1000)
  reason!: string;
}
