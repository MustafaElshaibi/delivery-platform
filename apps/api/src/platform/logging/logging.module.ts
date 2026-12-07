import { type DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { IncomingMessage } from 'node:http';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { getRequestId } from '../http/request-id.js';
import { traceLogFields } from '../observability/tracing.js';
import { REDACT_PATHS } from './redact-paths.js';
import { redactSearch } from './redact-search.js';

export { REDACT_PATHS };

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
              // Trace correlation on every line; empty when telemetry is off.
              mixin: traceLogFields,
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
