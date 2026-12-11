import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CurrentPrincipal, type Principal } from '../../identity/identity.public.js';
import { type DeviceOwner, DeviceTokenService } from '../application/device-token.service.js';
import {
  DeviceTokenDto,
  DeviceTokenListDto,
  RefreshDeviceTokenDto,
  RegisterDeviceTokenDto,
  RevokedDto,
} from './device-token.dto.js';

/** The owner is the account, its session's application and the session itself, never the body. */
const ownerOf = (principal: Principal): DeviceOwner => ({
  userId: principal.userId,
  app: principal.clientType,
  sessionId: principal.sessionId,
});

/**
 * Push device tokens of the signed-in account (T-NOTIFY-003). Any signed-in session, like
 * `/me/notifications`. The token is a secret: responses carry a hint, never the token.
 */
@ApiTags('notifications')
@ApiErrorResponses(401)
@Controller('me/device-tokens')
export class DeviceTokensController {
  constructor(private readonly tokens: DeviceTokenService) {}

  @Get()
  @ApiOperation({ summary: 'Your registered devices in this app' })
  @ApiEnvelopedResponse(DeviceTokenListDto)
  async list(@CurrentPrincipal() principal: Principal) {
    return { items: await this.tokens.list(ownerOf(principal)) };
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Register this installation for push (the same token again refreshes it)',
    description:
      'A token another account held moves to you. Signing out or ending the session revokes it.',
  })
  @ApiEnvelopedResponse(DeviceTokenDto)
  @ApiErrorResponses(400)
  register(@CurrentPrincipal() principal: Principal, @Body() body: RegisterDeviceTokenDto) {
    return this.tokens.register(ownerOf(principal), body);
  }

  @Put(':deviceTokenId')
  @ApiOperation({ summary: 'Replace the token of a registered device (the provider rotated it)' })
  @ApiEnvelopedResponse(DeviceTokenDto)
  @ApiErrorResponses(400, 404)
  refresh(
    @CurrentPrincipal() principal: Principal,
    @Param('deviceTokenId', new ParseUUIDPipe()) id: string,
    @Body() body: RefreshDeviceTokenDto,
  ) {
    return this.tokens.refresh(ownerOf(principal), id, body.token);
  }

  @Delete(':deviceTokenId')
  @ApiOperation({ summary: 'Stop push on this device (revoking again is a no-op)' })
  @ApiEnvelopedResponse(RevokedDto)
  @ApiErrorResponses(404)
  async revoke(
    @CurrentPrincipal() principal: Principal,
    @Param('deviceTokenId', new ParseUUIDPipe()) id: string,
  ) {
    await this.tokens.revoke(ownerOf(principal), id);
    return { status: 'ok' as const };
  }
}
