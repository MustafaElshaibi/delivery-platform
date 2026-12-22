import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { IncidentEvidenceService } from '../application/incident-evidence.service.js';

export class AttachEvidenceDto {
  @ApiProperty({
    format: 'uuid',
    description: 'A finished INCIDENT_EVIDENCE upload of your own',
  })
  @IsUUID()
  fileId!: string;
  @ApiPropertyOptional({ description: 'What it shows (at most 500 characters)' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

export class SupersedeEvidenceDto {
  @ApiProperty({ description: '3–500 characters' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class IncidentEvidenceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) incidentId!: string;
  @ApiProperty({ enum: ['COURIER', 'STAFF'] }) uploader!: string;
  @ApiProperty({ format: 'uuid' }) uploadedBy!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: String, nullable: true }) fileName!: string | null;
  @ApiProperty() contentType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: Date, nullable: true }) supersededAt!: Date | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) supersededBy!: string | null;
  @ApiProperty({ type: String, nullable: true }) supersedeReason!: string | null;
}

export class EvidenceLinkDto {
  @ApiProperty({ description: 'Short-lived download URL' }) url!: string;
  @ApiProperty() expiresAt!: Date;
}

/** The responsible courier's photos and PDF of a failed delivery, while it is open. */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('courier/deliveries/:deliveryId/incident-evidence')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierIncidentEvidenceController {
  constructor(private readonly evidence: IncidentEvidenceService) {}

  @Get()
  @ApiOperation({ summary: 'The files I attached to this failed delivery' })
  @ApiEnvelopedResponse(IncidentEvidenceDto, { isArray: true })
  list(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
  ) {
    return this.evidence.courierList(p.userId, deliveryId);
  }

  @Post()
  @ApiOperation({ summary: 'Attach a file while the incident is open' })
  @ApiEnvelopedResponse(IncidentEvidenceDto, { status: 201 })
  attach(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Body() body: AttachEvidenceDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.evidence.courierAttach(p.userId, deliveryId, body, ctx);
  }

  @Post(':evidenceId/supersede')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark one of my files as wrong (it is kept)' })
  @ApiEnvelopedResponse(IncidentEvidenceDto)
  supersede(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Param('evidenceId', new ParseUUIDPipe()) evidenceId: string,
    @Body() body: SupersedeEvidenceDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.evidence.courierSupersede(p.userId, deliveryId, evidenceId, body.reason, ctx);
  }
}

/** Staff: read with compensation.read (every incident handler has it), write with deliveries.manage. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/delivery-incidents/:incidentId/evidence')
export class AdminIncidentEvidenceController {
  constructor(private readonly evidence: IncidentEvidenceService) {}

  @Get()
  @RequirePermissions(Permission.COMPENSATION_READ)
  @ApiOperation({ summary: 'The files of an incident, including superseded ones' })
  @ApiEnvelopedResponse(IncidentEvidenceDto, { isArray: true })
  list(@Param('incidentId', new ParseUUIDPipe()) incidentId: string) {
    return this.evidence.list(incidentId);
  }

  @Get(':evidenceId/url')
  @RequirePermissions(Permission.COMPENSATION_READ)
  @ApiOperation({ summary: 'A short-lived link to one file (audited)' })
  @ApiEnvelopedResponse(EvidenceLinkDto)
  url(
    @CurrentPrincipal() principal: Principal,
    @Param('incidentId', new ParseUUIDPipe()) incidentId: string,
    @Param('evidenceId', new ParseUUIDPipe()) evidenceId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.evidence.download(incidentId, evidenceId, { principal, ctx });
  }

  @Post()
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  @ApiOperation({ summary: 'Attach a file to an incident' })
  @ApiEnvelopedResponse(IncidentEvidenceDto, { status: 201 })
  attach(
    @CurrentPrincipal() principal: Principal,
    @Param('incidentId', new ParseUUIDPipe()) incidentId: string,
    @Body() body: AttachEvidenceDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.evidence.staffAttach(incidentId, body, { principal, ctx });
  }

  @Post(':evidenceId/supersede')
  @HttpCode(200)
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  @ApiOperation({ summary: 'Mark a file as wrong, with a reason (it is kept)' })
  @ApiEnvelopedResponse(IncidentEvidenceDto)
  supersede(
    @CurrentPrincipal() principal: Principal,
    @Param('incidentId', new ParseUUIDPipe()) incidentId: string,
    @Param('evidenceId', new ParseUUIDPipe()) evidenceId: string,
    @Body() body: SupersedeEvidenceDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.evidence.staffSupersede(incidentId, evidenceId, body.reason, { principal, ctx });
  }
}
