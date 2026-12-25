import { type DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import type { Options } from 'pino-http';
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

function withDestination(
  destination: DestinationStream | undefined,
  options: Options,
): Options | [Options, DestinationStream] {
  return destination ? [{ ...options, transport: undefined }, destination] : options;
}

/** Where lines go: unset means standard output. Tests replace it to read what was written. */
export const LOG_DESTINATION = Symbol('LOG_DESTINATION');

@Module({
  providers: [{ provide: LOG_DESTINATION, useValue: undefined }],
  exports: [LOG_DESTINATION],
})
export class LogDestinationModule {}

/** Structured JSON logging (Pino) for the API or worker process. */
@Module({})
export class LoggingModule {
  static forService(service: 'api' | 'worker'): DynamicModule {
    return {
      module: LoggingModule,
      imports: [
        LoggerModule.forRootAsync({
          imports: [LogDestinationModule],
          inject: [APP_ENV, LOG_DESTINATION],
          useFactory: (env: AppEnv, destination?: DestinationStream) => ({
            // The closing line of a request carries what was assigned while it ran.
            assignResponse: true,
            pinoHttp: withDestination(destination, {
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
            }),
          }),
        }),
      ],
    };
  }
}
