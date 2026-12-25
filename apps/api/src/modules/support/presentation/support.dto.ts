import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { REQUESTER_APPS, type RequesterApp } from '../application/support-order-access.js';
import {
  BODY_LENGTH,
  NOTE_LENGTH,
  SUBJECT_LENGTH,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  type TicketCategory,
  type TicketPriority,
  type TicketStatus,
} from '../domain/ticket-state.js';

const VISIBILITIES = ['PUBLIC', 'INTERNAL'] as const;
const AUTHOR_TYPES = ['REQUESTER', 'STAFF', 'SYSTEM'];

const subject = {
  minLength: SUBJECT_LENGTH[0],
  maxLength: SUBJECT_LENGTH[1],
  description: 'Trimmed; characters are counted after trimming',
};
const body = { minLength: BODY_LENGTH[0], maxLength: BODY_LENGTH[1], description: 'Trimmed' };
const note = { minLength: NOTE_LENGTH[0], maxLength: NOTE_LENGTH[1] };

// ── Requester ───────────────────────────────────────────────────────────────

export class OpenTicketDto {
  @ApiProperty({ enum: TICKET_CATEGORIES })
  @IsIn(TICKET_CATEGORIES)
  category!: TicketCategory;

  @ApiProperty(subject)
  @IsString()
  subject!: string;

  @ApiProperty(body)
  @IsString()
  body!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      "The order the ticket is about: the customer's own, a merchant member's branch order, or one the courier was assigned to (otherwise 404)",
  })
  @IsOptional()
  @IsUUID()
  orderId?: string;
}

export class ReplyDto {
  @ApiProperty(body)
  @IsString()
  body!: string;
}

export class OwnTicketsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The previous page’s `nextCursor`' })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class OwnTicketSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'Human reference', example: '1024' }) number!: string;
  @ApiProperty({ enum: TICKET_CATEGORIES }) category!: string;
  @ApiProperty({ enum: TICKET_STATUSES }) status!: string;
  @ApiProperty() subject!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '48213907' }) orderNumber!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'The last message you can see' })
  lastMessageAt!: string;
}

export class OwnTicketPageDto {
  @ApiProperty({ type: [OwnTicketSummaryDto] }) items!: OwnTicketSummaryDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) nextCursor!: string | null;
}

export class OwnTicketMessageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['YOU', 'SUPPORT'] }) author!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class OwnTicketDto extends OwnTicketSummaryDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) resolvedAt!: string | null;
  @ApiProperty({ description: 'A reply is accepted now (the API checks again)' })
  canReply!: boolean;
  @ApiProperty({ type: [OwnTicketMessageDto] }) messages!: OwnTicketMessageDto[];
}

// ── Staff ───────────────────────────────────────────────────────────────────

export class AdminTicketsQueryDto {
  @ApiPropertyOptional({ enum: TICKET_STATUSES })
  @IsOptional()
  @IsIn(TICKET_STATUSES)
  status?: TicketStatus;

  @ApiPropertyOptional({ enum: TICKET_CATEGORIES })
  @IsOptional()
  @IsIn(TICKET_CATEGORIES)
  category?: TicketCategory;

  @ApiPropertyOptional({ enum: TICKET_PRIORITIES })
  @IsOptional()
  @IsIn(TICKET_PRIORITIES)
  priority?: TicketPriority;

  @ApiPropertyOptional({ description: 'A staff user id, `me` or `none` (unassigned)' })
  @IsOptional()
  @Matches(/^(me|none|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)
  assignee?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orderId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  requesterId?: string;

  @ApiPropertyOptional({ description: 'The ticket reference' })
  @IsOptional()
  @Matches(/^[1-9][0-9]{0,15}$/)
  number?: string;

  @ApiPropertyOptional({
    enum: ['newest', 'queue'],
    default: 'newest',
    description:
      '`newest`: latest opened first. `queue`: URGENT first, then the longest without a visible message',
  })
  @IsOptional()
  @IsIn(['newest', 'queue'])
  sort?: 'newest' | 'queue';

  @ApiPropertyOptional({ description: 'The previous page’s `nextCursor` (same sort)' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class AdminOpenTicketDto {
  @ApiProperty({ enum: TICKET_CATEGORIES })
  @IsIn(TICKET_CATEGORIES)
  category!: TicketCategory;

  @ApiProperty({ ...subject, description: 'Visible to the requester, when there is one' })
  @IsString()
  subject!: string;

  @ApiProperty(body)
  @IsString()
  body!: string;

  @ApiPropertyOptional({
    enum: VISIBILITIES,
    default: 'INTERNAL',
    description: 'Of the first message. PUBLIC needs a requester and notifies them',
  })
  @IsOptional()
  @IsIn(VISIBILITIES)
  visibility?: 'PUBLIC' | 'INTERNAL';

  @ApiPropertyOptional({ enum: TICKET_PRIORITIES, default: 'NORMAL' })
  @IsOptional()
  @IsIn(TICKET_PRIORITIES)
  priority?: TicketPriority;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orderId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'With `requesterApp`' })
  @IsOptional()
  @IsUUID()
  requesterId?: string;

  @ApiPropertyOptional({
    enum: REQUESTER_APPS,
    description: 'The application the requester sees the ticket in; with `requesterId`',
  })
  @IsOptional()
  @IsIn(REQUESTER_APPS)
  requesterApp?: RequesterApp;
}

export class AdminMessageDto {
  @ApiProperty(body)
  @IsString()
  body!: string;

  @ApiProperty({
    enum: VISIBILITIES,
    description: 'PUBLIC: a reply the requester reads. INTERNAL: a staff note',
  })
  @IsIn(VISIBILITIES)
  visibility!: 'PUBLIC' | 'INTERNAL';
}

class VersionedDto {
  @ApiProperty({ minimum: 0, description: 'The version you saw; a different one is a 409' })
  @IsInt()
  @Min(0)
  expectedVersion!: number;
}

export class AssignTicketDto extends VersionedDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'null: unassign' })
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  assigneeId!: string | null;
}

export class TicketPriorityDto extends VersionedDto {
  @ApiProperty({ enum: TICKET_PRIORITIES })
  @IsIn(TICKET_PRIORITIES)
  priority!: TicketPriority;

  @ApiPropertyOptional(note)
  @IsOptional()
  @IsString()
  reason?: string;
}

export class TicketStatusDto extends VersionedDto {
  @ApiProperty({ enum: TICKET_STATUSES })
  @IsIn(TICKET_STATUSES)
  status!: TicketStatus;

  @ApiPropertyOptional({ ...note, description: 'Required to reopen a resolved ticket' })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional({ ...note, description: 'Required to resolve; staff only' })
  @IsOptional()
  @IsString()
  resolutionNote?: string;
}

export class AdminTicketRowDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() number!: string;
  @ApiProperty() subject!: string;
  @ApiProperty({ enum: TICKET_CATEGORIES }) category!: string;
  @ApiProperty({ enum: TICKET_PRIORITIES }) priority!: string;
  @ApiProperty({ enum: TICKET_STATUSES }) status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) requesterId!: string | null;
  @ApiProperty({ type: String, enum: REQUESTER_APPS, nullable: true })
  requesterApp!: string | null;
  @ApiProperty({ type: String, nullable: true }) requesterName!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '48213907' }) orderNumber!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) marketId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) assigneeId!: string | null;
  @ApiProperty({ type: String, nullable: true }) assigneeName!: string | null;
  @ApiProperty({ type: Date }) createdAt!: Date;
  @ApiProperty({ type: Date }) lastMessageAt!: Date;
  @ApiProperty() version!: number;
}

export class AdminTicketPageDto {
  @ApiProperty({ type: [AdminTicketRowDto] }) items!: AdminTicketRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}

export class AdminTicketMessageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: AUTHOR_TYPES }) authorType!: string;
  @ApiProperty({ type: String, nullable: true }) authorName!: string | null;
  @ApiProperty({ enum: VISIBILITIES }) visibility!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ type: Date }) createdAt!: Date;
}

export class AdminTicketEventDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['STATUS', 'ASSIGNEE', 'PRIORITY'] }) kind!: string;
  @ApiProperty({ type: String, nullable: true }) from!: string | null;
  @ApiProperty({ type: String, nullable: true }) to!: string | null;
  @ApiProperty({ enum: AUTHOR_TYPES }) actorType!: string;
  @ApiProperty({ type: String, nullable: true }) actorName!: string | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: Date }) createdAt!: Date;
}

export class AdminTicketDto extends AdminTicketRowDto {
  @ApiProperty({ format: 'uuid' }) openedById!: string;
  @ApiProperty({ type: String, nullable: true }) openedByName!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolutionNote!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolvedByName!: string | null;
  @ApiProperty({ type: Date, nullable: true }) resolvedAt!: Date | null;
  @ApiProperty({ type: Date, nullable: true }) closedAt!: Date | null;
  @ApiProperty({ enum: TICKET_STATUSES, isArray: true, description: 'What staff may move it to' })
  nextStatuses!: string[];
  @ApiProperty({ type: [AdminTicketMessageDto] }) messages!: AdminTicketMessageDto[];
  @ApiProperty({ type: [AdminTicketEventDto] }) events!: AdminTicketEventDto[];
}

export class TicketCreatedDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() number!: string;
}

export class TicketMessageCreatedDto {
  @ApiProperty({ format: 'uuid' }) ticketId!: string;
  @ApiProperty({ format: 'uuid' }) messageId!: string;
}
