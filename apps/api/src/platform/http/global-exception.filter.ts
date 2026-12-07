import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { captureError } from '../observability/error-reporting.js';
import { mapError } from './error-mapping.js';
import { getRequestId } from './request-id.js';
import type { ErrorEnvelope } from './envelope.js';

/** Converts every HTTP error into the standard error envelope (plan §11.2). */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(GlobalExceptionFilter.name);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      throw exception; // Socket.IO / worker contexts handle their own errors.
    }
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const mapped = mapError(exception);

    if (mapped.unexpected) {
      const requestId = getRequestId(req);
      // The log line also carries trace_id (logger mixin).
      this.logger.error(
        { err: exception, path: req.path, method: req.method, requestId },
        'Unhandled error',
      );
      captureError(exception, 'http', { method: req.method, requestId });
    }

    if (res.headersSent) {
      return;
    }

    const body: ErrorEnvelope = {
      success: false,
      error: { code: mapped.code, message: mapped.message, details: mapped.details },
      meta: { requestId: getRequestId(req) ?? null },
    };
    res.status(mapped.status).json(body);
  }
}
