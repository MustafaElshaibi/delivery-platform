import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../../platform/storage/object-storage.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { FileService } from '../application/file.service.js';
import { type FilePurposeValue, PURPOSES } from '../domain/file-rules.js';
import { OkDto } from '../../../platform/http/ok.dto.js';

const PURPOSE_VALUES = Object.keys(PURPOSES) as FilePurposeValue[];
const STATUSES = ['PENDING', 'READY', 'REJECTED', 'EXPIRED', 'DELETED'] as const;

export class StartUploadDto {
  @ApiProperty({ enum: PURPOSE_VALUES }) @IsIn(PURPOSE_VALUES) purpose!: FilePurposeValue;
  @ApiProperty({ example: 'image/png' }) @IsString() @Length(3, 100) contentType!: string;
  @ApiProperty({ example: 48213, description: 'Exact size in bytes (signed into the URL)' })
  @IsInt()
  @Min(1)
  @Max(52_428_800)
  sizeBytes!: number;
  @ApiPropertyOptional({ example: 'logo.png' })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  fileName?: string;
}

class UploadHeadersDto {
  @ApiProperty({ name: 'Content-Type' }) 'Content-Type'!: string;
}

export class UploadTicketDto {
  @ApiProperty({ format: 'uuid' }) fileId!: string;
  @ApiProperty({ description: 'PUT the bytes here before expiresAt' }) uploadUrl!: string;
  @ApiProperty({ enum: ['PUT'] }) method!: 'PUT';
  @ApiProperty({ type: UploadHeadersDto }) headers!: UploadHeadersDto;
  @ApiProperty() expiresAt!: Date;
}

export class FileDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: PURPOSE_VALUES }) purpose!: string;
  @ApiProperty() isPublic!: boolean;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty() contentType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty({ type: String, nullable: true }) sha256!: string | null;
  @ApiProperty({ type: String, nullable: true }) originalName!: string | null;
  @ApiProperty({ format: 'uuid' }) ownerId!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: Date, nullable: true }) completedAt!: Date | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Public: permanent URL. Private: valid until urlExpiresAt (5 min). READY only',
  })
  url!: string | null;
  @ApiProperty({ type: Date, nullable: true }) urlExpiresAt!: Date | null;
}

export class TakeDownPictureDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Why (audited)' })
  @IsString()
  @MaxLength(1000)
  reason!: string;
}

export class StorageStatusDto {
  @ApiProperty() configured!: boolean;
  @ApiProperty() reachable!: boolean;
  @ApiProperty() detail!: string;
  @ApiProperty() publicBucket!: string;
  @ApiProperty() privateBucket!: string;
}

/** Files (T-STORAGE-001, ADR-0022): upload in three steps, then read or remove. */
@ApiTags('files')
@ApiErrorResponses(400, 401, 403, 404, 409, 422, 503)
@Controller()
export class FilesController {
  constructor(
    private readonly files: FileService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  @Post('files/uploads')
  @ApiOperation({
    summary: 'Start an upload: returns a presigned PUT URL for the exact size and type',
    description:
      'BRANDING_ASSET needs branding.manage (public, PNG/JPEG/WebP, 2 MiB). COURIER_DOCUMENT is ' +
      "the courier's own (private, PNG/JPEG/PDF, 10 MiB). PRODUCT_IMAGE needs merchant.portal " +
      '(public, PNG/JPEG/WebP, 5 MiB; attached to a product with catalog.manage). ' +
      'STORE_IMAGE is the same for a branch logo or cover (attached with store.settings). ' +
      'MERCHANT_DOCUMENT (private, PNG/JPEG/PDF, 10 MiB) is for merchant owners and ' +
      'merchants.manage; it is read only through the merchant document routes. ' +
      'REFUND_EVIDENCE (private, same types) needs refunds.disburse and is read only through the ' +
      'refund disbursement routes. PAYOUT_EVIDENCE (private, same types) needs payouts.reconcile ' +
      'and is read only through settlement. LEDGER_ADJUSTMENT_EVIDENCE (private, same types) needs ' +
      'ledger.adjustments.propose. INCIDENT_EVIDENCE (private, same types) is for couriers and ' +
      'deliveries.manage and is read only through the incident evidence routes. Images are ' +
      'stored without identifying metadata and at most 8192 px a side. The URL lives 10 minutes.',
  })
  @ApiEnvelopedResponse(UploadTicketDto, { status: 201 })
  start(@CurrentPrincipal() principal: Principal, @Body() body: StartUploadDto) {
    return this.files.start(principal, body);
  }

  @Post('files/:fileId/complete')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Finish an upload: the API checks size and real type, then stores the file',
  })
  @ApiEnvelopedResponse(FileDto)
  complete(
    @CurrentPrincipal() principal: Principal,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.files.complete(principal, fileId, ctx);
  }

  @Get('files/:fileId')
  @ApiOperation({
    summary: 'A file and its URL (private files: short-lived, staff access audited)',
  })
  @ApiEnvelopedResponse(FileDto)
  view(
    @CurrentPrincipal() principal: Principal,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.files.view(principal, fileId, ctx);
  }

  @Delete('files/:fileId')
  @ApiOperation({ summary: 'Remove a file (its owner; branding files: branding.manage)' })
  @ApiEnvelopedResponse(OkDto)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.files.remove(principal, fileId, ctx);
    return { status: 'ok' };
  }

  @Post('admin/files/:fileId/take-down')
  @HttpCode(200)
  @RequirePermissions(Permission.MERCHANTS_MANAGE)
  @ApiOperation({
    summary: 'Remove an unsuitable product or branch picture everywhere (audited, permanent)',
  })
  @ApiEnvelopedResponse(OkDto)
  async takeDown(
    @CurrentPrincipal() principal: Principal,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Body() body: TakeDownPictureDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.files.takeDown(principal, fileId, body.reason, ctx);
    return { status: 'ok' };
  }

  @Get('admin/system/storage')
  @RequirePermissions(Permission.AUDIT_READ)
  @ApiOperation({ summary: 'Storage status for administrators (no keys or addresses)' })
  @ApiEnvelopedResponse(StorageStatusDto)
  async status() {
    const health = await this.storage.health();
    return {
      configured: this.storage.configured,
      ...health,
      publicBucket: this.storage.bucket('public'),
      privateBucket: this.storage.bucket('private'),
    };
  }
}
