import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { TemplateAdminService } from '../application/template-admin.service.js';
import {
  TEMPLATE_CHANNELS,
  TEMPLATE_LOCALES,
  TEMPLATE_SCOPES,
  type TemplateChannel,
  type TemplateLocale,
  type TemplateScope,
} from '../domain/template-registry.js';

const WHATSAPP_STATES = ['NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED'] as const;

class VariableDto {
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Personal data, a code or token, or money: never on push' })
  sensitive!: boolean;
  @ApiProperty() optional!: boolean;
  @ApiProperty({ description: 'Every template of the key must use it' }) required!: boolean;
  @ApiProperty() description!: string;
  @ApiProperty({ description: 'What the preview shows; never real data' }) sample!: string;
}

class BuiltInDto {
  @ApiProperty({ enum: TEMPLATE_CHANNELS }) channel!: string;
  @ApiProperty({ enum: TEMPLATE_LOCALES }) locale!: string;
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty() body!: string;
}

class KeyDto {
  @ApiProperty() key!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: TEMPLATE_CHANNELS, isArray: true }) channels!: string[];
  @ApiProperty({ type: VariableDto, isArray: true }) variables!: VariableDto[];
  @ApiProperty({
    type: BuiltInDto,
    isArray: true,
    description: 'The text the code sends when nothing is published (shown as "built-in")',
  })
  builtIn!: BuiltInDto[];
}

class LimitDto {
  @ApiProperty({ enum: TEMPLATE_CHANNELS }) channel!: string;
  @ApiProperty({ type: Number, nullable: true }) titleMax!: number | null;
  @ApiProperty() bodyMax!: number;
  @ApiProperty() titleRequired!: boolean;
}

export class TemplateCatalogDto {
  @ApiProperty({ type: KeyDto, isArray: true }) keys!: KeyDto[];
  @ApiProperty({ type: LimitDto, isArray: true }) limits!: LimitDto[];
}

class VersionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['DRAFT', 'PUBLISHED', 'ARCHIVED'] }) status!: string;
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty() body!: string;
  @ApiProperty({ type: Number, nullable: true, description: 'Set on a rollback copy' })
  sourceVersion!: number | null;
  @ApiProperty({ enum: WHATSAPP_STATES }) whatsappApproval!: string;
  @ApiProperty({ type: String, nullable: true }) whatsappTemplateName!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) createdBy!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) publishedBy!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) publishedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) archivedAt!: string | null;
}

export class TemplateDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty({ enum: TEMPLATE_CHANNELS }) channel!: string;
  @ApiProperty({ enum: TEMPLATE_LOCALES }) locale!: string;
  @ApiProperty({ enum: TEMPLATE_SCOPES }) scope!: string;
  @ApiProperty({ type: String, nullable: true }) country!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) marketId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: VersionDto, isArray: true, description: 'Newest first' })
  versions!: VersionDto[];
}

class MarketOptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

export class TemplateListDto {
  @ApiProperty({ type: TemplateDto, isArray: true }) templates!: TemplateDto[];
  @ApiProperty({ type: MarketOptionDto, isArray: true }) markets!: MarketOptionDto[];
}

class IssueDto {
  @ApiProperty({ enum: ['title', 'body'] }) field!: string;
  @ApiProperty() code!: string;
  @ApiPropertyOptional() detail?: string;
}

export class TemplatePreviewResultDto {
  @ApiProperty() valid!: boolean;
  @ApiProperty({ type: IssueDto, isArray: true }) issues!: IssueDto[];
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty({ type: String, nullable: true }) body!: string | null;
}

class TextDto {
  @ApiProperty({ example: 'order.accepted' })
  @Matches(/^[a-z][a-z0-9_.]{2,63}$/)
  key!: string;

  @ApiProperty({ enum: TEMPLATE_CHANNELS })
  @IsIn(TEMPLATE_CHANNELS)
  channel!: TemplateChannel;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'Absent for SMS and WhatsApp' })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  title?: string | null;

  @ApiProperty({ description: 'Plain text with {{variable}} placeholders only' })
  @IsString()
  @MaxLength(6000)
  body!: string;
}

export class PreviewTemplateDto extends TextDto {}

export class SaveDraftDto extends TextDto {
  @ApiProperty({ enum: TEMPLATE_LOCALES })
  @IsIn(TEMPLATE_LOCALES)
  locale!: TemplateLocale;

  @ApiProperty({ enum: TEMPLATE_SCOPES })
  @IsIn(TEMPLATE_SCOPES)
  scope!: TemplateScope;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'YE' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(/^[A-Z]{2}$/)
  country?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  marketId?: string | null;
}

export class WhatsappApprovalDto {
  @ApiProperty({ enum: WHATSAPP_STATES })
  @IsIn(WHATSAPP_STATES)
  status!: (typeof WHATSAPP_STATES)[number];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The provider’s template name',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(/^[a-z0-9_]{1,255}$/)
  providerTemplateName?: string | null;
}

const actor = (principal: Principal, ctx: RequestContext) => ({
  userId: principal.userId,
  requestId: ctx.requestId,
});

/**
 * Notification templates (T-NOTIFY-002, ADR-0037). Reading and drafting need the read and manage
 * permissions; publishing, archiving and rolling back need the publish permission and a recent
 * proof of identity (T-AUTH-020, ADR-0027). Keys, channels and variables come from code.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422, 429)
@Controller('admin/notification-templates')
export class AdminNotificationTemplatesController {
  constructor(private readonly templates: TemplateAdminService) {}

  @Get('catalog')
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_READ)
  @ApiOperation({ summary: 'The template keys with their channels, variables and built-in text' })
  @ApiEnvelopedResponse(TemplateCatalogDto)
  catalog() {
    return this.templates.catalog();
  }

  @Get()
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_READ)
  @ApiOperation({ summary: 'Templates with all their versions' })
  @ApiQuery({ name: 'key', required: false })
  @ApiQuery({ name: 'channel', required: false, enum: TEMPLATE_CHANNELS })
  @ApiEnvelopedResponse(TemplateListDto)
  list(@Query('key') key?: string, @Query('channel') channel?: string) {
    return this.templates.list({
      ...(key && /^[a-z][a-z0-9_.]{2,63}$/.test(key) ? { key } : {}),
      ...(channel && (TEMPLATE_CHANNELS as readonly string[]).includes(channel) ? { channel } : {}),
    });
  }

  @Get(':id')
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_READ)
  @ApiOperation({ summary: 'One template with its versions' })
  @ApiEnvelopedResponse(TemplateDto)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.templates.get(id);
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_READ)
  @ApiOperation({ summary: 'Check a text and render it with sample values (nothing is stored)' })
  @ApiEnvelopedResponse(TemplatePreviewResultDto)
  preview(@Body() body: PreviewTemplateDto) {
    return this.templates.preview(body);
  }

  @Put('draft')
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_MANAGE)
  @ApiOperation({
    summary: 'Create or replace the draft of one key, channel, language and scope',
    description:
      'Refused (400 TEMPLATE_INVALID) when the text uses an unknown variable, a sensitive one on push, a missing code, block syntax or goes over the channel limit.',
  })
  @ApiEnvelopedResponse(TemplateDto)
  saveDraft(
    @CurrentPrincipal() principal: Principal,
    @Body() body: SaveDraftDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.saveDraft(actor(principal, ctx), body);
  }

  @Put(':id/versions/:version/whatsapp-approval')
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_MANAGE)
  @ApiOperation({ summary: 'Record the WhatsApp provider’s approval of a version' })
  @ApiEnvelopedResponse(TemplateDto)
  whatsappApproval(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body: WhatsappApprovalDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.setWhatsappApproval(actor(principal, ctx), id, version, body);
  }

  @Post(':id/versions/:version/publish')
  @HttpCode(200)
  @RequireRecentAuth()
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_PUBLISH)
  @ApiOperation({ summary: 'Publish a draft (the published version is archived)' })
  @ApiEnvelopedResponse(TemplateDto)
  publish(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseIntPipe) version: number,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.publish(actor(principal, ctx), id, version);
  }

  @Post(':id/versions/:version/archive')
  @HttpCode(200)
  @RequireRecentAuth()
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_PUBLISH)
  @ApiOperation({ summary: 'Archive a version (the built-in text applies if it was the live one)' })
  @ApiEnvelopedResponse(TemplateDto)
  archive(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseIntPipe) version: number,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.archive(actor(principal, ctx), id, version);
  }

  @Post(':id/versions/:version/rollback')
  @HttpCode(200)
  @RequireRecentAuth()
  @RequirePermissions(Permission.NOTIFICATION_TEMPLATES_PUBLISH)
  @ApiOperation({
    summary: 'Publish a new version copied from an earlier one (history is kept)',
  })
  @ApiEnvelopedResponse(TemplateDto)
  rollback(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseIntPipe) version: number,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.rollback(actor(principal, ctx), id, version);
  }
}
