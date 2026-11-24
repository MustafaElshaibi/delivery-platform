import { ValidationPipe, type ValidationError } from '@nestjs/common';
import type { ErrorDetail } from '../../common/errors/domain-error.js';
import { ApiError } from './api-error.js';
import { ErrorCode } from './error-codes.js';

/** Flattens nested class-validator errors into `{ field: "a.b[0].c", issue }` details. */
export function flattenValidationErrors(errors: ValidationError[], parent = ''): ErrorDetail[] {
  const details: ErrorDetail[] = [];
  for (const error of errors) {
    const field = /^\d+$/.test(error.property)
      ? `${parent}[${error.property}]`
      : parent
        ? `${parent}.${error.property}`
        : error.property;
    for (const issue of Object.values(error.constraints ?? {})) {
      details.push({ field, issue });
    }
    if (error.children?.length) {
      details.push(...flattenValidationErrors(error.children, field));
    }
  }
  return details;
}

/**
 * Server-side input validation is mandatory for every endpoint (plan §11.1, §18.4).
 * Unknown properties are rejected so clients cannot smuggle fields such as prices or roles.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    stopAtFirstError: false,
    exceptionFactory: (errors) =>
      new ApiError(
        400,
        ErrorCode.VALIDATION_FAILED,
        'Request validation failed.',
        flattenValidationErrors(errors),
      ),
  });
}
