import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../modules/identity/identity.public.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../http/openapi.js';
import { FailedJobsService } from './failed-jobs.service.js';

class FailedJobsQuery {
  @ApiProperty({ type: Number, required: false, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
  @ApiProperty({ type: Number, required: false, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset = 0;
  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  eventType?: string;
  @ApiProperty({ enum: ['FAILED'], required: false })
  @IsOptional()
  @IsIn(['FAILED'])
  status?: 'FAILED';
}

class RetryDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

class FailedJobDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() eventType!: string;
  @ApiProperty({ enum: ['FAILED'] }) status!: string;
  @ApiProperty() attempts!: number;
  @ApiProperty() redispatchCount!: number;
  @ApiProperty() aggregateType!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time', required: false }) availableAt?: Date;
  @ApiProperty({ format: 'date-time', nullable: true, required: false }) dispatchedAt?: Date | null;
  @ApiProperty({ type: String, nullable: true, description: 'Sanitized failure summary' })
  lastError?: string | null;
}

class FailedJobPageDto {
  @ApiProperty({ type: FailedJobDto, isArray: true }) items!: FailedJobDto[];
  @ApiProperty() total!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() offset!: number;
}

class FailedEventTypeDto {
  @ApiProperty() eventType!: string;
  @ApiProperty() count!: number;
}

class RetryResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['PENDING'] }) status!: string;
}

@ApiTags('admin-failed-jobs')
@Controller('admin/failed-jobs')
@RequirePermissions(Permission.FAILED_JOBS)
@ApiErrorResponses(400, 401, 403, 404, 409)
export class FailedJobsController {
  constructor(private readonly jobs: FailedJobsService) {}

  @Get()
  @ApiOperation({ summary: 'List failed outbox jobs' })
  @ApiEnvelopedResponse(FailedJobPageDto)
  list(@Query() query: FailedJobsQuery) {
    return this.jobs.list(query.limit, query.offset, query.eventType);
  }

  @Get('event-types')
  @ApiOperation({ summary: 'The event types with failed jobs, and how many' })
  @ApiEnvelopedResponse(FailedEventTypeDto, { isArray: true })
  eventTypes() {
    return this.jobs.eventTypes();
  }

  @Get(':jobId')
  @ApiOperation({ summary: 'Inspect failed outbox job metadata' })
  @ApiEnvelopedResponse(FailedJobDto)
  detail(@Param('jobId', ParseUUIDPipe) id: string) {
    return this.jobs.detail(id);
  }

  @Post(':jobId/retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retry a failed integration event' })
  @ApiEnvelopedResponse(RetryResultDto)
  retry(
    @Param('jobId', ParseUUIDPipe) id: string,
    @Body() body: RetryDto,
    @CurrentPrincipal() actor: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.jobs.retry(id, actor.userId, body.reason, context.requestId);
  }
}
