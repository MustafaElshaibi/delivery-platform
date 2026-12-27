import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Permission, RequirePermissions } from '../../identity/identity.public.js';
import { AuditLogView } from '../application/audit-log-view.service.js';

export class AuditLogQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({
    description: 'An exact action (`user.role_granted`) or a prefix ending in `.` (`support.`)',
  })
  @IsOptional()
  @Matches(/^[A-Za-z0-9_.-]{1,100}$/)
  action?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 64)
  resourceType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 128)
  resourceId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 128)
  requestId?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Default: 7 days before `to` (or now), unless resourceId or requestId is given',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ description: 'The previous page’s `nextCursor`, with the same filters' })
  @IsOptional()
  @IsString()
  @Length(1, 256)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class AuditLogEntryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty({ enum: ['USER', 'SYSTEM'] }) actorType!: string;
  @ApiProperty({ type: String, nullable: true }) actorId!: string | null;
  @ApiProperty({ type: String, nullable: true }) actorName!: string | null;
  @ApiProperty() action!: string;
  @ApiProperty() resourceType!: string;
  @ApiProperty({ type: String, nullable: true }) resourceId!: string | null;
  @ApiProperty({ type: String, nullable: true }) requestId!: string | null;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Values under sensitive keys are returned as [REDACTED]',
  })
  metadata!: Record<string, unknown>;
}

export class AuditLogPageDto {
  @ApiProperty({ type: [AuditLogEntryDto] }) items!: AuditLogEntryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'The start of the window that was searched; null: no limit',
  })
  from!: string | null;
}

export class AuditTermsDto {
  @ApiProperty({ type: [String], example: ['user.role_granted'] }) actions!: string[];
  @ApiProperty({ type: [String], example: ['user'] }) resourceTypes!: string[];
}

/** The audit trail for staff (T-WEB-009). Read-only: no route writes, edits or deletes. */
@ApiTags('admin-audit')
@ApiErrorResponses(400, 401, 403)
@Controller('admin/audit-logs')
export class AuditLogController {
  constructor(private readonly view: AuditLogView) {}

  @Get()
  @RequirePermissions(Permission.AUDIT_READ)
  @ApiOperation({ summary: 'Audit entries, newest first, with filters and cursor pages' })
  @ApiEnvelopedResponse(AuditLogPageDto)
  list(@Query() query: AuditLogQueryDto) {
    return this.view.list(query);
  }

  @Get('terms')
  @RequirePermissions(Permission.AUDIT_READ)
  @ApiOperation({ summary: 'The actions and record types of the latest entries, for the filters' })
  @ApiEnvelopedResponse(AuditTermsDto)
  terms() {
    return this.view.terms();
  }
}
