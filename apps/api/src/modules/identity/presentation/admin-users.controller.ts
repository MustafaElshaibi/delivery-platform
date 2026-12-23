import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { AdminUsersService } from '../application/admin-users.service.js';
import type { Principal, RequestContext } from '../application/principal.js';
import { ACCOUNT_ROLES, Permission, PLATFORM_ROLES, type Role } from '../domain/permissions.js';
import {
  CurrentPrincipal,
  ReqContext,
  RequirePermissions,
  RequireRecentAuth,
} from './auth.guards.js';
import {
  AdminUserDto,
  CreateStaffDto,
  EndSessionsDto,
  GrantRoleDto,
  ResetMfaDto,
  StatusResponseDto,
  SuspendUserDto,
  UserIdResponseDto,
} from './identity.dto.js';
import { DomainError } from '../../../common/errors/domain-error.js';

function parseRole(value: string): Role {
  if (([...ACCOUNT_ROLES, ...PLATFORM_ROLES] as readonly string[]).includes(value)) {
    return value as Role;
  }
  throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Unknown role.', [
    { field: 'role', issue: 'must be a known role' },
  ]);
}

/** Platform administration of accounts. Every mutation is audited. */
@ApiTags('admin')
@ApiErrorResponses(401, 403, 404)
@Controller('admin')
export class AdminUsersController {
  constructor(private readonly admin: AdminUsersService) {}

  @RequireRecentAuth()
  @Post('staff')
  @RequirePermissions(Permission.ROLES_PLATFORM_MANAGE)
  @ApiOperation({ summary: 'Create a platform staff account (sets password via reset flow)' })
  @ApiEnvelopedResponse(UserIdResponseDto, { status: 201 })
  createStaff(
    @CurrentPrincipal() actor: Principal,
    @Body() body: CreateStaffDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.createStaff(actor, body, ctx);
  }

  @Get('users/:userId')
  @RequirePermissions(Permission.USERS_READ)
  @ApiOperation({ summary: 'View an account (access is audited)' })
  @ApiEnvelopedResponse(AdminUserDto)
  get(
    @CurrentPrincipal() actor: Principal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.getUser(actor, userId, ctx);
  }

  @Post('users/:userId/suspend')
  @RequirePermissions(Permission.USERS_SUSPEND)
  @HttpCode(200)
  @ApiOperation({ summary: 'Suspend an account and revoke all its sessions' })
  @ApiEnvelopedResponse(StatusResponseDto)
  async suspend(
    @CurrentPrincipal() actor: Principal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: SuspendUserDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.admin.suspend(actor, userId, body.reason, ctx);
    return { status: 'ok' };
  }

  @Post('users/:userId/activate')
  @RequirePermissions(Permission.USERS_SUSPEND)
  @HttpCode(200)
  @ApiOperation({ summary: 'Re-activate a suspended account' })
  @ApiEnvelopedResponse(StatusResponseDto)
  async activate(
    @CurrentPrincipal() actor: Principal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.admin.activate(actor, userId, ctx);
    return { status: 'ok' };
  }

  @RequireRecentAuth()
  @Post('users/:userId/sessions/revoke')
  @RequirePermissions(Permission.USERS_SUSPEND)
  @HttpCode(200)
  @ApiOperation({ summary: 'End all sessions of an account without suspending it' })
  @ApiEnvelopedResponse(StatusResponseDto)
  async endSessions(
    @CurrentPrincipal() actor: Principal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: EndSessionsDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.admin.endSessions(actor, userId, body.reason, ctx);
    return { status: 'ok' };
  }

  @RequireRecentAuth()
  @Post('users/:userId/mfa/reset')
  @RequirePermissions(Permission.USERS_MFA_RESET)
  @HttpCode(200)
  @ApiOperation({
    summary: 'Remove a lost second factor and end all sessions (super admin; never your own)',
  })
  @ApiEnvelopedResponse(StatusResponseDto)
  @ApiErrorResponses(400, 409)
  async resetMfa(
    @CurrentPrincipal() actor: Principal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: ResetMfaDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.admin.resetMfa(actor, userId, body, ctx);
    return { status: 'ok' };
  }

  @RequireRecentAuth()
  @Post('users/:userId/roles')
  @HttpCode(200)
  @ApiOperation({ summary: 'Grant a role (permission depends on the role)' })
  @ApiEnvelopedResponse(StatusResponseDto)
  async grant(
    @CurrentPrincipal() actor: Principal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: GrantRoleDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.admin.grantRole(actor, userId, body.role, ctx);
    return { status: 'ok' };
  }

  @RequireRecentAuth()
  @Delete('users/:userId/roles/:role')
  @ApiOperation({ summary: 'Revoke a role' })
  @ApiEnvelopedResponse(StatusResponseDto)
  async revoke(
    @CurrentPrincipal() actor: Principal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Param('role') role: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.admin.revokeRole(actor, userId, parseRole(role), ctx);
    return { status: 'ok' };
  }
}
