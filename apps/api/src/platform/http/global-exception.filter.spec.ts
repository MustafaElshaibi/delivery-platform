import type { ArgumentsHost } from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';
import { accessRefusal, DomainError } from '../../common/errors/domain-error.js';
import { GlobalExceptionFilter } from './global-exception.filter.js';

function run(exception: unknown) {
  const warned: unknown[] = [];
  const sent: { status?: number; body?: unknown } = {};
  const logger = {
    setContext: () => undefined,
    warn: (line: unknown) => warned.push(line),
    error: () => undefined,
  } as unknown as PinoLogger;
  const req = {
    method: 'GET',
    path: '/api/v1/merchants/0190/secret',
    route: { path: '/api/v1/merchants/:merchantId' },
    headers: { authorization: 'Bearer token-value' },
    body: { email: 'person@example.test' },
    principal: { userId: 'u1', sessionId: 's1', phone: '+967700000000' },
    id: 'req-1',
  };
  const res = {
    headersSent: false,
    status(status: number) {
      sent.status = status;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
    },
  };
  new GlobalExceptionFilter(logger).catch(exception, {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost);
  return { warned, sent };
}

describe('GlobalExceptionFilter security events', () => {
  it('logs ids, the route template and the code, and nothing else about the request', () => {
    const { warned } = run(new DomainError('FORBIDDEN', 'FORBIDDEN', 'No.'));
    expect(warned).toEqual([
      {
        securityEvent: 'access_refused',
        status: 403,
        code: 'FORBIDDEN',
        method: 'GET',
        route: '/api/v1/merchants/:merchantId',
        userId: 'u1',
        sessionId: 's1',
        requestId: 'req-1',
        suppressed: 0,
      },
    ]);
  });

  it('records an ownership refusal that answers as not found, without saying so', () => {
    const missing = () => new DomainError('NOT_FOUND', 'MERCHANT_NOT_FOUND', 'Merchant not found.');
    const plain = run(missing());
    const refused = run(accessRefusal(missing()));
    expect(plain.warned).toEqual([
      expect.objectContaining({ securityEvent: 'resource_not_found' }),
    ]);
    expect(refused.warned).toEqual([expect.objectContaining({ securityEvent: 'access_refused' })]);
    expect(refused.sent).toEqual(plain.sent);
  });
});
