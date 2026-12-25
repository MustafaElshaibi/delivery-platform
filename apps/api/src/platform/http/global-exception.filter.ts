import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../common/errors/domain-error.js';
import { captureError } from '../observability/error-reporting.js';
import { SecurityEventLog, securityEventOf } from '../observability/security-events.js';
import { mapError } from './error-mapping.js';
import { getRequestId } from './request-id.js';
import type { ErrorEnvelope } from './envelope.js';

/** Converts every HTTP error into the standard error envelope (plan §11.2). */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly securityEvents = new SecurityEventLog();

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

    // Set by AuthGuard; absent for anonymous requests. Only ids, never who the person is.
    const { principal } = req as Request & {
      principal?: { userId: string; sessionId: string };
    };
    const event = securityEventOf(mapped.status, mapped.code, {
      ownershipRefused: exception instanceof DomainError && exception.accessRefused === true,
      signedIn: principal !== undefined,
    });
    if (event) {
      const route = (req.route as { path?: string } | undefined)?.path;
      // No message and no details: both can repeat what the client sent.
      const line = this.securityEvents.record(event, {
        status: mapped.status,
        code: mapped.code,
        method: req.method,
        route: route ?? 'unmatched',
        userId: principal?.userId,
        sessionId: principal?.sessionId,
        requestId: getRequestId(req),
      });
      if (line) {
        this.logger.warn(line, event === 'access_refused' ? 'Access refused' : 'Request refused');
      }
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
