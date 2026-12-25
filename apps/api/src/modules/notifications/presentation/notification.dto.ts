import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { MAX_PAGE_SIZE } from '../application/notification.service.js';
import { NotificationType } from '../domain/notification-policy.js';

export class NotificationsQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The `nextCursor` of the previous page: returns notifications older than it',
  })
  @IsOptional()
  @IsUUID()
  before?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

export class NotificationTextDto {
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty() body!: string;
}

export class NotificationTextsDto {
  @ApiProperty({ type: NotificationTextDto, nullable: true }) ar!: NotificationTextDto | null;
  @ApiProperty({ type: NotificationTextDto, nullable: true }) en!: NotificationTextDto | null;
}

export class NotificationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;

  @ApiProperty({
    description: `What happened; clients render the text in the user's language and must ignore types they do not know. Current types: ${Object.values(NotificationType).join(', ')}`,
    example: NotificationType.orderAccepted,
  })
  type!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'Ids and codes the type refers to, for example `orderId`, `orderNumber` (beside every `orderId`), `deliveryId`, `ticketId`, `ticketNumber`, `reasonCode`. Never personal data',
    example: { orderId: '0193e7c4-8f3a-7b2c-9d41-5a6b7c8d9e0f', orderNumber: '48213907' },
  })
  data!: Record<string, string>;

  @ApiProperty({ format: 'date-time' }) createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true }) readAt!: Date | null;

  @ApiPropertyOptional({
    type: NotificationTextsDto,
    description:
      'Text written by an administrator for this type (T-NOTIFY-002), per language. Absent: render your own wording',
  })
  text?: NotificationTextsDto;
}

export class NotificationPageDto {
  @ApiProperty({ type: [NotificationDto] }) items!: NotificationDto[];

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Pass as `before` for the next page; null on the last page',
  })
  nextCursor!: string | null;

  @ApiProperty({ minimum: 0 }) unreadCount!: number;
}

export class UnreadCountDto {
  @ApiProperty({ minimum: 0 }) count!: number;
}

export class MarkedReadDto {
  @ApiProperty({ minimum: 0, description: 'How many notifications were unread' }) updated!: number;
}
