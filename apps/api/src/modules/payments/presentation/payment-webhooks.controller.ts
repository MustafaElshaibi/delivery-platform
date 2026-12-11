import { Controller, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../../../platform/http/public.decorator.js';
import { WebhookInboxService } from '../application/webhook-inbox.service.js';

/**
 * Provider webhooks (ADR-0036 §5.1). `@Public`: there is no session, the signature over the exact
 * raw body is the credential. A provider-only operation, so it is not in the OpenAPI contract.
 * 200 is returned only after the event row and its outbox row are committed.
 */
@ApiTags('payments')
@Controller('payments/webhooks')
export class PaymentWebhooksController {
  constructor(private readonly inbox: WebhookInboxService) {}

  @Public()
  @Post(':providerKey/:configId')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async receive(
    @Param('providerKey') providerKey: string,
    @Param('configId', new ParseUUIDPipe()) configId: string,
    @Req() req: Request & { rawBody?: Buffer },
  ): Promise<{ received: true }> {
    await this.inbox.receive({
      providerKey: providerKey.slice(0, 64),
      configId,
      rawBody: req.rawBody,
      signatureOf: (name) => {
        const value = req.headers[name.toLowerCase()];
        return typeof value === 'string' ? value : undefined;
      },
    });
    return { received: true };
  }
}
