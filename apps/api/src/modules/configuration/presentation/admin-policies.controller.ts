import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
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
} from '../../identity/identity.public.js';
import { PolicyAdminService } from '../application/policy-admin.service.js';
import { POLICY_SCOPES, type PolicyScope } from '../domain/policy-registry.js';

const FREE_OBJECT = { type: 'object', additionalProperties: true } as const;

class FieldSpecDto {
  @ApiProperty() name!: string;
  @ApiProperty() label!: string;
  @ApiProperty({
    enum: ['meters', 'seconds', 'minutes', 'hours', 'days', 'count', 'minor_units', 'flag', 'none'],
  })
  unit!: string;
  @ApiProperty({
    enum: ['int', 'int_list', 'money', 'bool', 'text', 'url', 'color', 'file', 'choice'],
  })
  kind!: string;
  @ApiProperty({ required: false, type: [String] }) options?: string[];
  @ApiProperty({ required: false, enum: ['BRANDING_ASSET'] }) filePurpose?: string;
  @ApiProperty({ required: false, type: [String], description: 'file only: accepted types' })
  fileTypes?: string[];
  @ApiProperty({ required: false }) min?: number;
  @ApiProperty({ required: false }) max?: number;
  @ApiProperty({ required: false }) minItems?: number;
  @ApiProperty({ required: false }) maxItems?: number;
  @ApiProperty({ required: false, description: 'May be left empty' }) optional?: boolean;
}

export class PolicyDefinitionDto {
  @ApiProperty({ example: 'dispatch.radii' }) key!: string;
  @ApiProperty({ enum: ['dispatch', 'orders', 'customers', 'couriers', 'merchants', 'platform'] })
  family!: string;
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: POLICY_SCOPES, isArray: true }) scopes!: string[];
  @ApiProperty({ description: 'Permission needed to change it' }) permission!: string;
  @ApiProperty({ type: FieldSpecDto, isArray: true }) fields!: FieldSpecDto[];
  @ApiProperty({ ...FREE_OBJECT, nullable: true, description: 'null: no approved default' })
  defaultValue!: Record<string, unknown> | null;
  @ApiProperty({ description: 'What a change affects (DC-004)' }) appliesTo!: string;
  @ApiProperty({ description: 'Changes can be dated in the future' }) schedulable!: boolean;
  @ApiProperty({
    required: false,
    enum: ['branding', 'maps', 'settlement'],
    description: 'Edited on a dedicated page, not the generic Policies page',
  })
  editor?: string;
}

class InheritedDto {
  @ApiProperty({ ...FREE_OBJECT, nullable: true }) value!: Record<string, unknown> | null;
  @ApiProperty({ type: String, enum: POLICY_SCOPES, nullable: true, description: 'null: default' })
  scope!: string | null;
  @ApiProperty({ type: String, nullable: true }) subjectId!: string | null;
}

export class UpcomingPolicyChangeDto {
  @ApiProperty() revision!: number;
  @ApiProperty({ ...FREE_OBJECT, nullable: true, description: 'null: the override ends then' })
  value!: Record<string, unknown> | null;
  @ApiProperty() effectiveFrom!: Date;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: String, nullable: true }) createdByName!: string | null;
}

export class PolicyScopeViewDto {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: POLICY_SCOPES }) scope!: string;
  @ApiProperty({ format: 'uuid' }) subjectId!: string;
  @ApiProperty({ description: 'Latest revision here (0 = never set); send as expectedRevision' })
  revision!: number;
  @ApiProperty({ ...FREE_OBJECT, nullable: true, description: 'This scope’s own value' })
  override!: Record<string, unknown> | null;
  @ApiProperty({ type: InheritedDto }) inherited!: InheritedDto;
  @ApiProperty({ ...FREE_OBJECT, nullable: true }) effective!: Record<string, unknown> | null;
  @ApiProperty({ type: String, nullable: true, description: 'Market currency for money fields' })
  currency!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Minor-unit digits of the currency' })
  currencyExponent!: number | null;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty({
    type: () => UpcomingPolicyChangeDto,
    isArray: true,
    description: 'Pending scheduled changes at this scope, soonest first',
  })
  upcoming!: UpcomingPolicyChangeDto[];
}

export class PolicyRevisionDto {
  @ApiProperty() revision!: number;
  @ApiProperty({ enum: ['CURRENT', 'SUPERSEDED', 'SCHEDULED', 'CANCELLED', 'CANCELLATION'] })
  status!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  effectiveFrom!: Date | null;
  @ApiProperty({ type: Number, nullable: true, description: 'The revision this one cancels' })
  cancelsRevision!: number | null;
  @ApiProperty({ ...FREE_OBJECT, nullable: true }) value!: Record<string, unknown> | null;
  @ApiProperty({ ...FREE_OBJECT, nullable: true }) previousValue!: Record<string, unknown> | null;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) createdBy!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Who made the change' })
  createdByName!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class ChangePolicyDto {
  @ApiProperty({
    ...FREE_OBJECT,
    nullable: true,
    description: 'The whole value (see the catalogue fields); null removes this scope’s override',
  })
  @ValidateIf((_, v) => v !== null)
  @IsObject()
  value!: Record<string, unknown> | null;
  @ApiProperty({ description: 'Recorded with the revision and in the audit log' })
  @IsString()
  @Length(3, 500)
  reason!: string;
  @ApiProperty({ description: 'The revision you saw (optimistic concurrency)' })
  @IsInt()
  @Min(0)
  expectedRevision!: number;
  @ApiProperty({
    required: false,
    type: String,
    format: 'date-time',
    description: 'Apply from this future instant (schedulable policies only); omit to apply now',
  })
  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/(Z|[+-]\d{2}:\d{2})$/, { message: 'effectiveFrom needs a time zone' })
  effectiveFrom?: string;
}

export class CancelScheduledPolicyDto {
  @ApiProperty({ description: 'Recorded with the cancellation and in the audit log' })
  @IsString()
  @Length(3, 500)
  reason!: string;
  @ApiProperty({ description: 'The revision you saw (optimistic concurrency)' })
  @IsInt()
  @Min(0)
  expectedRevision!: number;
}

class SubjectQuery {
  @IsOptional() @IsString() subjectId?: string;
}

export class PolicySubjectDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) marketId!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Markets only: currency code' })
  currency!: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Markets only: minor-unit digits of the currency',
  })
  currencyExponent!: number | null;
}

/**
 * Business policies (DC-001, ADR-0012). Reading needs `policies.read`; each policy names the
 * permission needed to change it (operations or finance). Every change is a new, audited revision.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/policies')
@RequirePermissions(Permission.POLICIES_READ)
export class AdminPoliciesController {
  constructor(private readonly policies: PolicyAdminService) {}

  @Get()
  @ApiOperation({ summary: 'All business policies: fields, units, ranges, scopes, defaults' })
  @ApiEnvelopedResponse(PolicyDefinitionDto, { isArray: true })
  catalogue() {
    return this.policies.catalogue();
  }

  @Get('subjects/:scope')
  @ApiOperation({ summary: 'Markets, cities or branches to choose a policy scope from' })
  @ApiEnvelopedResponse(PolicySubjectDto, { isArray: true })
  subjects(@Param('scope', new ParseEnumPipe(POLICY_SCOPES)) scope: PolicyScope) {
    return this.policies.subjects(scope);
  }

  @Get(':key/scopes/:scope')
  @ApiOperation({
    summary: 'A policy at one scope: inherited value, own override, effective value',
  })
  @ApiQuery({
    name: 'subjectId',
    type: String,
    required: false,
    description: 'Market, city, store or courier id',
  })
  @ApiEnvelopedResponse(PolicyScopeViewDto)
  view(
    @CurrentPrincipal() principal: Principal,
    @Param('key') key: string,
    @Param('scope', new ParseEnumPipe(POLICY_SCOPES)) scope: PolicyScope,
    @Query() query: SubjectQuery,
  ) {
    return this.policies.view(principal, key, scope, query.subjectId);
  }

  @Get(':key/scopes/:scope/history')
  @ApiOperation({ summary: 'Revisions at one scope, newest first, with the previous value' })
  @ApiQuery({ name: 'subjectId', type: String, required: false })
  @ApiEnvelopedResponse(PolicyRevisionDto, { isArray: true })
  history(
    @Param('key') key: string,
    @Param('scope', new ParseEnumPipe(POLICY_SCOPES)) scope: PolicyScope,
    @Query() query: SubjectQuery,
  ) {
    return this.policies.history(key, scope, query.subjectId);
  }

  @Put(':key/scopes/:scope')
  @ApiOperation({
    summary:
      'Set (or with value null remove) the override at one scope; rollback = set an older value',
  })
  @ApiQuery({ name: 'subjectId', type: String, required: false })
  @ApiEnvelopedResponse(PolicyScopeViewDto)
  change(
    @CurrentPrincipal() principal: Principal,
    @Param('key') key: string,
    @Param('scope', new ParseEnumPipe(POLICY_SCOPES)) scope: PolicyScope,
    @Query() query: SubjectQuery,
    @Body() body: ChangePolicyDto,
    @ReqContext() ctx: RequestContext,
  ) {
    if (body.value === undefined) throw new BadRequestException('value is required');
    const { effectiveFrom, ...input } = body;
    return this.policies.change({ principal, ctx }, key, scope, query.subjectId, {
      ...input,
      ...(effectiveFrom ? { effectiveFrom: new Date(effectiveFrom) } : {}),
    });
  }

  @Post(':key/scopes/:scope/scheduled/:revision/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a scheduled change before it takes effect' })
  @ApiQuery({ name: 'subjectId', type: String, required: false })
  @ApiEnvelopedResponse(PolicyScopeViewDto)
  cancelScheduled(
    @CurrentPrincipal() principal: Principal,
    @Param('key') key: string,
    @Param('scope', new ParseEnumPipe(POLICY_SCOPES)) scope: PolicyScope,
    @Param('revision', ParseIntPipe) revision: number,
    @Query() query: SubjectQuery,
    @Body() body: CancelScheduledPolicyDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.policies.cancelScheduled(
      { principal, ctx },
      key,
      scope,
      query.subjectId,
      revision,
      body,
    );
  }
}
