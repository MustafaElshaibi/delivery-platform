import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from './config/config.module.js';
import { HealthController } from './platform/health/health.controller.js';
import { ResponseEnvelopeInterceptor } from './platform/http/envelope.js';
import { GlobalExceptionFilter } from './platform/http/global-exception.filter.js';
import { LoggingModule } from './platform/logging/logging.module.js';
import { PlatformModule } from './platform/platform.module.js';

/**
 * Root module of the HTTP API process.
 * Business modules (identity, merchants, catalog, orders, …) are added under src/modules/
 * as their phases are implemented — see IMPLEMENTATION_PLAN.md.
 */
@Module({
  imports: [ConfigModule, LoggingModule.forService('api'), PlatformModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
  ],
})
export class AppModule {}
