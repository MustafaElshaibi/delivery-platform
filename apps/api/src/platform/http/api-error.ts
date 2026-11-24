import { HttpException } from '@nestjs/common';
import type { ErrorDetail } from '../../common/errors/domain-error.js';

/**
 * HTTP-layer error with an explicit stable code. Use in controllers/guards/infrastructure
 * when the failure is not a domain rule (e.g. readiness, idempotency, request validation).
 */
export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message, status);
    this.name = 'ApiError';
  }
}
