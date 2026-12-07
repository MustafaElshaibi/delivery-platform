import { type DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { IncomingMessage } from 'node:http';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { getRequestId } from '../http/request-id.js';
import { redactSearch } from './redact-search.js';

/**
 * Paths removed from every log line (plan §20.3: never log tokens, OTPs, card data, secrets).
 * Exported for unit testing.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.otpCode',
  // Delivery confirmation codes (D-025): in the courier's request and the customer's response.
  '*.pin',
  '*.secret',
  '*.cardNumber',
  '*.cvv',
  // Full addresses are personal data (plan §20.3): never in logs.
  '*.details',
  '*.district',
  '*.street',
  '*.building',
  '*.floor',
  '*.unit',
  '*.postalCode',
  '*.landmark',
  '*.courierNotes',
  '*.contactPhone',
];

/**
 * pino-pretty is a dev dependency and is absent from the production image. Only use it when it
 * is actually installed, so a misconfigured NODE_ENV can never crash a production container.
 */
function prettyTransportAvailable(): boolean {
  try {
    import.meta.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

/** Structured JSON logging (Pino) for the API or worker process. */
@Module({})
export class LoggingModule {
  static forService(service: 'api' | 'worker'): DynamicModule {
    return {
      module: LoggingModule,
      imports: [
        LoggerModule.forRootAsync({
          inject: [APP_ENV],
          useFactory: (env: AppEnv) => ({
            pinoHttp: {
              level: env.LOG_LEVEL,
              redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
              serializers: { req: redactSearch },
              // The request-id middleware runs first; reuse its value as the correlation id.
              genReqId: (req: IncomingMessage) => getRequestId(req) ?? 'unknown',
              customProps: () => ({ service }),
              autoLogging: {
                ignore: (req: IncomingMessage) => (req.url ?? '').includes('/health/'),
              },
              transport:
                env.NODE_ENV === 'development' && prettyTransportAvailable()
                  ? { target: 'pino-pretty', options: { singleLine: true } }
                  : undefined,
            },
          }),
        }),
      ],
    };
  }
}
