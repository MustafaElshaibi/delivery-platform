import { Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiError } from '../../../platform/http/api-error.js';
import { RawResponse } from '../../../platform/http/envelope.js';
import { ErrorCode } from '../../../platform/http/error-codes.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { DeliveryReceiptsService } from '../application/delivery-receipts.service.js';
import { RECEIPTS_ROUTE } from '../application/provider-account.js';

const refuse = () => new ApiError(401, ErrorCode.UNAUTHENTICATED, 'Refused.');

/**
 * Providers' status callbacks (ADR-0026), one URL per provider account. `@Public`: there is no
 * session, the provider's signature is the credential. A provider-only operation, so it is not in
 * the OpenAPI contract. The global per-IP rate limit and RECEIPT_BODY_LIMIT apply.
 */
@ApiTags('communications')
@Controller(RECEIPTS_ROUTE)
export class DeliveryReceiptsController {
  constructor(private readonly receipts: DeliveryReceiptsService) {}

  @Public()
  @Post(':providerId')
  @HttpCode(200)
  @RawResponse()
  @Header('content-type', 'text/plain; charset=utf-8')
  @ApiExcludeEndpoint()
  async receive(@Param('providerId') providerId: string, @Req() req: Request): Promise<string> {
    const accepted = await this.receipts.receive(providerId, {
      header: (name) => {
        const value = req.headers[name];
        return typeof value === 'string' ? value : undefined;
      },
      rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
    });
    if (!accepted) throw refuse();
    return '';
  }

  /** Meta checks a callback URL with a GET that must echo its challenge. */
  @Public()
  @Get(':providerId')
  @RawResponse()
  @Header('content-type', 'text/plain; charset=utf-8')
  @ApiExcludeEndpoint()
  async handshake(
    @Param('providerId') providerId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<string> {
    const challenge = await this.receipts.handshake(providerId, query);
    if (challenge === null) throw refuse();
    return challenge;
  }
}
