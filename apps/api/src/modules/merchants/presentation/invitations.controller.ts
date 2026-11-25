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
  AcceptInvitationSignedInDto,
} from './merchant.dto.js';

/** Accepting merchant invitations (D-022). Single use; expired or replaced tokens are refused. */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 409, 422, 429)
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

  @Post('me/merchant-invitations/accept')
  @AuthRateLimit()
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept an invitation with the signed-in account (email must match)' })
  @ApiEnvelopedResponse(AcceptedInvitationDto)
  acceptSignedIn(
    @CurrentPrincipal() principal: Principal,
    @Body() body: AcceptInvitationSignedInDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.memberships.acceptAsExistingUser(principal.userId, body.token, ctx);
  }
}
