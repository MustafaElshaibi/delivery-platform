import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { AuthRateLimit } from '../../../platform/rate-limit/rate-limit.js';
import { AccountService } from '../application/account.service.js';
import { MfaService } from '../application/mfa.service.js';
import type { Principal, RequestContext } from '../application/principal.js';
import { AllowMfaPending, CurrentPrincipal, ReqContext, RequireRecentAuth } from './auth.guards.js';
import {
  ChallengeResponseDto,
  ChangeIdentifierDto,
  ChangePasswordDto,
  ConfirmCodeDto,
  ActivateMfaDto,
  MfaEnrollmentDto,
  MeDto,
  RecoveryCodesDto,
  SessionDto,
  StatusResponseDto,
  UpdateProfileDto,
} from './identity.dto.js';

@ApiTags('me')
@ApiErrorResponses(401, 403)
@Controller('me')
export class MeController {
  constructor(
    private readonly account: AccountService,
    private readonly mfa: MfaService,
  ) {}

  @Get()
  @AllowMfaPending()
  @ApiOperation({ summary: 'Current account' })
  @ApiEnvelopedResponse(MeDto)
  profile(@CurrentPrincipal() principal: Principal) {
    return this.account.getProfile(principal);
  }

  @Patch()
  @ApiOperation({ summary: 'Update display name' })
  @ApiEnvelopedResponse(MeDto)
  update(@CurrentPrincipal() principal: Principal, @Body() body: UpdateProfileDto) {
    return this.account.updateDisplayName(principal, body.displayName);
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Active sessions of the current account' })
  @ApiEnvelopedResponse(SessionDto, { isArray: true })
  sessions(@CurrentPrincipal() principal: Principal) {
    return this.account.listSessions(principal);
  }

  @Delete('sessions/:sessionId')
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Revoke one of your sessions (needs a recent proof of identity)' })
  @ApiEnvelopedResponse(StatusResponseDto)
  async revokeSession(
    @CurrentPrincipal() principal: Principal,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.account.revokeOwnSession(principal, sessionId, ctx);
    return { status: 'ok' };
  }

  @Post('password')
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Change password (signs out other sessions)' })
  @ApiEnvelopedResponse(StatusResponseDto)
  async changePassword(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ChangePasswordDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.account.changePassword(principal, body.currentPassword, body.newPassword, ctx);
    return { status: 'ok' };
  }

  @Post('phone/verification')
  @AuthRateLimit()
  @HttpCode(202)
  @ApiOperation({ summary: 'Send a code to the current phone number' })
  @ApiEnvelopedResponse(ChallengeResponseDto, { status: 202 })
  @ApiErrorResponses(409, 429)
  verifyPhone(@CurrentPrincipal() principal: Principal) {
    return this.account.requestVerification(principal, 'phone');
  }

  @Post('email/verification')
  @AuthRateLimit()
  @HttpCode(202)
  @ApiOperation({ summary: 'Send a code to the current email address' })
  @ApiEnvelopedResponse(ChallengeResponseDto, { status: 202 })
  verifyEmail(@CurrentPrincipal() principal: Principal) {
    return this.account.requestVerification(principal, 'email');
  }

  @Post('phone/change')
  @RequireRecentAuth()
  @AuthRateLimit()
  @HttpCode(202)
  @ApiOperation({ summary: 'Change phone: re-enter password, then confirm the code sent to it' })
  @ApiEnvelopedResponse(ChallengeResponseDto, { status: 202 })
  changePhone(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ChangeIdentifierDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.account.requestIdentifierChange(
      principal,
      'phone',
      body.value,
      body.currentPassword,
      ctx,
      body.phoneCountry,
    );
  }

  @Post('email/change')
  @RequireRecentAuth()
  @AuthRateLimit()
  @HttpCode(202)
  @ApiOperation({ summary: 'Change email: re-enter password, then confirm the code sent to it' })
  @ApiEnvelopedResponse(ChallengeResponseDto, { status: 202 })
  changeEmail(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ChangeIdentifierDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.account.requestIdentifierChange(
      principal,
      'email',
      body.value,
      body.currentPassword,
      ctx,
    );
  }

  @Post('verifications/:challengeId/confirm')
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm a verification or identifier-change code' })
  @ApiEnvelopedResponse(StatusResponseDto)
  @ApiErrorResponses(409, 422)
  async confirm(
    @CurrentPrincipal() principal: Principal,
    @Param('challengeId', new ParseUUIDPipe()) challengeId: string,
    @Body() body: ConfirmCodeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.account.confirmChallenge(principal, challengeId, body.code, ctx);
    return { status: 'ok' };
  }

  @Post('mfa/totp/enroll')
  @AllowMfaPending()
  @RequireRecentAuth()
  @HttpCode(200)
  @ApiOperation({ summary: 'Start TOTP enrollment' })
  @ApiEnvelopedResponse(MfaEnrollmentDto)
  enroll(@CurrentPrincipal() principal: Principal) {
    return this.mfa.beginEnrollment(principal);
  }

  @Post('mfa/totp/activate')
  @AllowMfaPending()
  @RequireRecentAuth()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Activate TOTP with a first code; returns recovery codes once' })
  @ApiEnvelopedResponse(RecoveryCodesDto)
  activate(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ActivateMfaDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.mfa.activate(principal, body.code, ctx, body.endOtherSessions ?? false);
  }

  @Post('mfa/recovery-codes')
  @RequireRecentAuth()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Replace the recovery codes; returns the new ones once' })
  @ApiEnvelopedResponse(RecoveryCodesDto)
  @ApiErrorResponses(409)
  recoveryCodes(@CurrentPrincipal() principal: Principal, @ReqContext() ctx: RequestContext) {
    return this.mfa.regenerateRecoveryCodes(principal, ctx);
  }

  @Delete('mfa/totp')
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Turn the second factor off (not for staff or merchant owners who must have it)',
  })
  @ApiEnvelopedResponse(StatusResponseDto)
  @ApiErrorResponses(409, 422)
  async disableMfa(@CurrentPrincipal() principal: Principal, @ReqContext() ctx: RequestContext) {
    await this.mfa.disable(principal, ctx);
    return { status: 'ok' };
  }
}
