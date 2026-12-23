import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { AuthRateLimit } from '../../../platform/rate-limit/rate-limit.js';
import { AccountService } from '../application/account.service.js';
import { AuthService } from '../application/auth.service.js';
import { MfaService } from '../application/mfa.service.js';
import type { Principal, RequestContext } from '../application/principal.js';
import { SessionService } from '../application/session.service.js';
import { AllowMfaPending, CurrentPrincipal, ReqContext } from './auth.guards.js';
import {
  LoginDto,
  MfaVerifyDto,
  StepUpDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
  RefreshDto,
  RegisterCustomerDto,
  RegisterResponseDto,
  RequestIdResponseDto,
  StatusResponseDto,
  TokensResponseDto,
} from './identity.dto.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly account: AccountService,
    private readonly mfa: MfaService,
  ) {}

  @Post('register')
  @Public()
  @AuthRateLimit()
  @ApiOperation({ summary: 'Register a customer account (phone + password)' })
  @ApiEnvelopedResponse(RegisterResponseDto, { status: 201 })
  @ApiErrorResponses(400, 409, 429)
  register(@Body() body: RegisterCustomerDto, @ReqContext() ctx: RequestContext) {
    return this.auth.registerCustomer(body, ctx);
  }

  @Post('login')
  @Public()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Log in; phone for mobile apps, email for web consoles' })
  @ApiEnvelopedResponse(TokensResponseDto)
  @ApiErrorResponses(400, 401, 403, 429)
  login(@Body() body: LoginDto, @ReqContext() ctx: RequestContext) {
    return this.auth.login(body, ctx);
  }

  @Post('refresh')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate the refresh token; reuse of an old token revokes the session' })
  @ApiEnvelopedResponse(TokensResponseDto)
  @ApiErrorResponses(401)
  refresh(@Body() body: RefreshDto, @ReqContext() ctx: RequestContext) {
    return this.sessions.refresh(body.refreshToken, ctx);
  }

  @Post('logout')
  @AllowMfaPending()
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke the current session' })
  @ApiEnvelopedResponse(StatusResponseDto)
  @ApiErrorResponses(401)
  async logout(@CurrentPrincipal() principal: Principal, @ReqContext() ctx: RequestContext) {
    await this.auth.logout(principal.userId, principal.sessionId, ctx);
    return { status: 'ok' };
  }

  @Post('password-reset/request')
  @Public()
  @AuthRateLimit()
  @HttpCode(202)
  @ApiOperation({
    summary: 'Start a password reset; always returns a request id (no account enumeration)',
  })
  @ApiEnvelopedResponse(RequestIdResponseDto, { status: 202 })
  @ApiErrorResponses(400, 429)
  requestReset(@Body() body: PasswordResetRequestDto) {
    return this.account.requestPasswordReset(body.identifier, body.phoneCountry);
  }

  @Post('password-reset/confirm')
  @Public()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Set a new password with the code; signs out all sessions' })
  @ApiEnvelopedResponse(StatusResponseDto)
  @ApiErrorResponses(400, 422, 429)
  async confirmReset(@Body() body: PasswordResetConfirmDto, @ReqContext() ctx: RequestContext) {
    await this.account.confirmPasswordReset(body, ctx);
    return { status: 'ok' };
  }

  @Post('mfa/verify')
  @AllowMfaPending()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Complete MFA for this session (TOTP code or recovery code)' })
  @ApiEnvelopedResponse(StatusResponseDto)
  @ApiErrorResponses(409, 422)
  async verifyMfa(
    @CurrentPrincipal() principal: Principal,
    @Body() body: MfaVerifyDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.mfa.verifySession(principal, body, ctx);
    return { status: 'ok' };
  }

  @Post('step-up')
  @AllowMfaPending()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirm identity again for sensitive actions (code, or password without MFA)',
  })
  @ApiEnvelopedResponse(StatusResponseDto)
  @ApiErrorResponses(409, 422)
  async stepUp(
    @CurrentPrincipal() principal: Principal,
    @Body() body: StepUpDto,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.mfa.stepUp(principal, body, ctx);
    return { status: 'ok' };
  }
}
