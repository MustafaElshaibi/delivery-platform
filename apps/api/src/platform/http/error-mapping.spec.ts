import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { DomainError } from '../../common/errors/domain-error.js';
import { ApiError } from './api-error.js';
import { mapError } from './error-mapping.js';

describe('mapError', () => {
  it('maps domain error kinds to HTTP statuses and keeps the stable code', () => {
    const mapped = mapError(
      new DomainError('CONFLICT', 'ORDER_STATE_CONFLICT', 'The order cannot be changed.'),
    );
    expect(mapped).toMatchObject({ status: 409, code: 'ORDER_STATE_CONFLICT', unexpected: false });
    expect(mapError(new DomainError('RULE_VIOLATION', 'X', 'x')).status).toBe(422);
    expect(mapError(new DomainError('NOT_FOUND', 'X', 'x')).status).toBe(404);
    expect(mapError(new DomainError('FORBIDDEN', 'X', 'x')).status).toBe(403);
  });

  it('keeps ApiError codes and details', () => {
    const mapped = mapError(
      new ApiError(400, 'VALIDATION_FAILED', 'Request validation failed.', [
        { field: 'a', issue: 'bad' },
      ]),
    );
    expect(mapped).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    expect(mapped.details).toEqual([{ field: 'a', issue: 'bad' }]);
  });

  it('replaces framework messages with generic ones', () => {
    const mapped = mapError(new NotFoundException('Cannot GET /internal/secret-route'));
    expect(mapped).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(mapped.message).not.toContain('secret');
    expect(mapError(new BadRequestException('x')).code).toBe('BAD_REQUEST');
  });

  it('recognises malformed JSON wrapped by the Express adapter', () => {
    const wrapped = new BadRequestException('Unexpected end of JSON input', {
      cause: { type: 'entity.parse.failed', status: 400 },
    });
    expect(mapError(wrapped)).toMatchObject({ status: 400, code: 'MALFORMED_JSON' });
  });

  it('maps body-parser errors (http-errors convention)', () => {
    expect(mapError({ status: 400, expose: true, type: 'entity.parse.failed' })).toMatchObject({
      status: 400,
      code: 'MALFORMED_JSON',
    });
    expect(mapError({ status: 413, expose: true, type: 'entity.too.large' })).toMatchObject({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('hides unexpected errors behind INTERNAL_ERROR', () => {
    const mapped = mapError(new Error('connection string postgres://user:pw@host failed'));
    expect(mapped).toMatchObject({ status: 500, code: 'INTERNAL_ERROR', unexpected: true });
    expect(mapped.message).not.toContain('postgres');
    expect(mapError(new InternalServerErrorException('db down')).message).not.toContain('db down');
    expect(mapError('a thrown string').status).toBe(500);
  });
});
