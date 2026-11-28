import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { AuthRateLimit } from '../../../platform/rate-limit/rate-limit.js';
import {
  CurrentPrincipal,
  type Principal,
  ReqContext,
  type RequestContext,
} from '../../identity/identity.public.js';
import { MembershipService } from '../application/membership.service.js';
import {
  AcceptedInvitationDto,
  AcceptInvitationDto,
  AcceptInvitationExistingDto,
  AcceptInvitationSignedInDto,
  InvitationCodeRequestDto,
  InvitationCodeSentDto,
} from './merchant.dto.js';

/**
 * Accepting merchant invitations (D-022). Single use; expired or replaced tokens are refused; the
 * merchant, branch scope and inviter are re-checked at acceptance.
 */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 409, 422, 429)
@Controller()
export class MerchantInvitationsController {
  constructor(private readonly memberships: MembershipService) {}

  @Post('merchant-invitations/accept')
  @Public()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept an invitation by creating an account (email + password)' })
  @ApiEnvelopedResponse(AcceptedInvitationDto)
  async acceptNew(@Body() body: AcceptInvitationDto, @ReqContext() ctx: RequestContext) {
    const { merchantId } = await this.memberships.acceptWithNewAccount(body, ctx);
    return { merchantId };
  }

  @Post('merchant-invitations/existing-account/code')
  @Public()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Existing account, step 1: password of the account with the invited email',
    description:
      'T-AUTH-019. The invitation must be pending. The password is checked like a login ' +
      '(generic INVALID_CREDENTIALS, shared lockout) and a code is sent to the invited email. ' +
      'No session is issued.',
  })
  @ApiEnvelopedResponse(InvitationCodeSentDto)
  requestCode(@Body() body: InvitationCodeRequestDto, @ReqContext() ctx: RequestContext) {
    return this.memberships.startExistingAccountAcceptance(body, ctx);
  }

  @Post('merchant-invitations/existing-account/accept')
  @Public()
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Existing account, step 2: accept with the code sent to the invited email',
    description:
      'T-AUTH-019. Consumes the code and the invitation, marks the email verified and grants ' +
      'the membership in one transaction. Then sign in to merchant web as usual.',
  })
  @ApiEnvelopedResponse(AcceptedInvitationDto)
  acceptExisting(@Body() body: AcceptInvitationExistingDto, @ReqContext() ctx: RequestContext) {
    return this.memberships.acceptWithExistingAccount(body, ctx);
  }

  @Post('me/merchant-invitations/accept')
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept an invitation with the signed-in account (verified email must match)',
  })
  @ApiEnvelopedResponse(AcceptedInvitationDto)
  acceptSignedIn(
    @CurrentPrincipal() principal: Principal,
    @Body() body: AcceptInvitationSignedInDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.memberships.acceptAsExistingUser(principal.userId, body.token, ctx);
  }
}
