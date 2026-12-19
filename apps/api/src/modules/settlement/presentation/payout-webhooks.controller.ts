import { Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../../../platform/http/public.decorator.js';
import { PayoutWebhookInboxService } from '../application/payout-webhook-inbox.service.js';

/**
 * Payout provider webhooks (the ADR-0036 S3 pattern). `@Public`: there is no session, the signature
 * over the exact raw body is the credential. A provider-only operation, so it is not in the
 * OpenAPI contract. 200 is returned only after the event row and its outbox row are committed.
 */
@ApiTags('settlement')
@Controller('settlements/payout-webhooks')
export class PayoutWebhooksController {
  constructor(private readonly inbox: PayoutWebhookInboxService) {}

  @Public()
  @Post(':providerKey')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async receive(
    @Param('providerKey') providerKey: string,
    @Req() req: Request & { rawBody?: Buffer },
  ): Promise<{ received: true }> {
    await this.inbox.receive({
      providerKey: providerKey.slice(0, 64),
      rawBody: req.rawBody,
      signatureOf: (name) => {
        const value = req.headers[name.toLowerCase()];
        return typeof value === 'string' ? value : undefined;
      },
    });
    return { received: true };
  }
}
