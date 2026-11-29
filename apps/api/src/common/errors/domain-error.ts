/**
 * Base class for business-rule failures raised by domain and application code.
 *
 * Deliberately framework-free (plan §6.1: Domain must not depend on NestJS/HTTP).
 * The HTTP layer maps {@link DomainErrorKind} to a status code; `code` is a stable,
 * machine-readable identifier that clients may branch on (plan §11.2).
 */
export type DomainErrorKind =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RULE_VIOLATION'
  | 'FORBIDDEN'
  | 'UNAUTHENTICATED'
  | 'INVALID_INPUT'
  | 'RATE_LIMITED'
  /** A required dependency is not configured or not reachable (503). */
  | 'UNAVAILABLE';

export interface ErrorDetail {
  field?: string;
  issue: string;
}

export class DomainError extends Error {
  constructor(
    readonly kind: DomainErrorKind,
    readonly code: string,
    message: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
