import { HttpException } from '@nestjs/common';
import {
  DomainError,
  type DomainErrorKind,
  type ErrorDetail,
} from '../../common/errors/domain-error.js';
import { ApiError } from './api-error.js';
import { ErrorCode } from './error-codes.js';

export interface MappedError {
  status: number;
  code: string;
  message: string;
  details: ErrorDetail[];
  /** True when the error is unexpected and must be logged with its stack. */
  unexpected: boolean;
}

const KIND_TO_STATUS: Record<DomainErrorKind, number> = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RULE_VIOLATION: 422,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
};

const STATUS_TO_CODE: Record<number, string> = {
  400: ErrorCode.BAD_REQUEST,
  401: ErrorCode.UNAUTHENTICATED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  405: ErrorCode.METHOD_NOT_ALLOWED,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  415: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
  422: ErrorCode.UNPROCESSABLE,
  429: ErrorCode.RATE_LIMITED,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};

/** Generic, non-leaking messages for errors not raised by our own code. */
const STATUS_TO_MESSAGE: Record<number, string> = {
  400: 'The request is invalid.',
  401: 'Authentication is required.',
  403: 'You do not have permission to perform this action.',
  404: 'The requested resource was not found.',
  405: 'This method is not allowed for the resource.',
  409: 'The request conflicts with the current state of the resource.',
  413: 'The request body is too large.',
  415: 'The request content type is not supported.',
  422: 'The request could not be processed.',
  429: 'Too many requests. Please retry later.',
  503: 'The service is temporarily unavailable.',
};

const INTERNAL: MappedError = {
  status: 500,
  code: ErrorCode.INTERNAL_ERROR,
  message: 'An unexpected error occurred.',
  details: [],
  unexpected: true,
};

const MALFORMED_JSON: MappedError = {
  status: 400,
  code: ErrorCode.MALFORMED_JSON,
  message: 'The request body is not valid JSON.',
  details: [],
  unexpected: false,
};

interface HttpErrorLike {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
  expose?: unknown;
}

/**
 * Converts any thrown value into the public error contract (plan §11.2).
 * Never exposes stack traces, internal messages of unexpected errors, or secrets.
 */
export function mapError(exception: unknown): MappedError {
  if (exception instanceof DomainError) {
    return {
      status: KIND_TO_STATUS[exception.kind],
      code: exception.code,
      message: exception.message,
      details: exception.details,
      unexpected: false,
    };
  }

  if (exception instanceof ApiError) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: exception.message,
      details: exception.details,
      unexpected: exception.getStatus() >= 500,
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    // Nest's Express adapter wraps body-parser JSON errors in BadRequestException({ cause }).
    if (
      status === 400 &&
      (exception.cause as HttpErrorLike | undefined)?.type === 'entity.parse.failed'
    ) {
      return MALFORMED_JSON;
    }
    if (status >= 500) {
      return { ...INTERNAL, status, code: STATUS_TO_CODE[status] ?? ErrorCode.INTERNAL_ERROR };
    }
    return {
      status,
      code: STATUS_TO_CODE[status] ?? ErrorCode.BAD_REQUEST,
      message: STATUS_TO_MESSAGE[status] ?? 'The request could not be completed.',
      details: [],
      unexpected: false,
    };
  }

  // Errors raised by Express middleware such as body-parser (http-errors convention).
  if (typeof exception === 'object' && exception !== null) {
    const e = exception as HttpErrorLike;
    const status = typeof e.status === 'number' ? e.status : e.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500 && e.expose === true) {
      if (e.type === 'entity.parse.failed') {
        return MALFORMED_JSON;
      }
      return {
        status,
        code: STATUS_TO_CODE[status] ?? ErrorCode.BAD_REQUEST,
        message: STATUS_TO_MESSAGE[status] ?? 'The request could not be completed.',
        details: [],
        unexpected: false,
      };
    }
  }

  return INTERNAL;
}
