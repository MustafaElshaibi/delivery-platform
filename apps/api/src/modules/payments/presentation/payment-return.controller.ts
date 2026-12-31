import { createHash } from 'node:crypto';
import { Controller, Get, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../../platform/http/public.decorator.js';

const STYLE =
  'body{margin:0;min-height:100vh;display:grid;place-items:center;font:18px/1.6 system-ui,sans-serif;' +
  'color:#2b1a1c;background:#fbf6f1;text-align:center}main{padding:24px;max-width:26rem}' +
  'h1{font-size:1.35rem;margin:0 0 .25rem}p{margin:0 0 1.75rem}';
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');

const PAGE = `<!doctype html>
<html lang="ar">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Wassel</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<section dir="rtl"><h1>ارجع إلى التطبيق</h1><p>أغلق هذه الصفحة. حالة الدفع تظهر في طلبك داخل التطبيق.</p></section>
<section dir="ltr" lang="en"><h1>Go back to the app</h1><p>Close this page. Your order in the app shows the state of the payment.</p></section>
</main>
</body>
</html>
`;

/**
 * Where the provider's hosted page sends the customer afterwards (`PAYMENT_RETURN_BASE_URL` =
 * `<api>/api/v1/payments/return`). One fixed page for success and cancel: it reads nothing from
 * the address and never says that a payment succeeded, because anyone can open it.
 */
@ApiTags('payments')
@Controller('payments/return')
export class PaymentReturnController {
  @Public()
  @Get('orders/:orderId/payment')
  @ApiExcludeEndpoint()
  page(@Res() res: Response): void {
    res
      .setHeader(
        'Content-Security-Policy',
        `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; frame-ancestors 'none'; base-uri 'none'`,
      )
      .type('html')
      .send(PAGE);
  }
}
