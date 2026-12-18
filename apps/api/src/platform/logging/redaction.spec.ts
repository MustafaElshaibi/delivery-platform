import { pino } from 'pino';
import { Writable } from 'node:stream';
import { REDACT_PATHS } from './logging.module.js';

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const logger = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, stream);
  return { logger, lines };
}

describe('log redaction (plan §20.3)', () => {
  it('removes credentials, tokens, OTPs and card data from log lines', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        req: { headers: { authorization: 'Bearer abc.def', cookie: 'sid=secret-cookie' } },
        body: {
          password: 'hunter2',
          refreshToken: 'rt-123',
          otp: '482913',
          cardNumber: '4111111111111111',
          pin: '0427',
          phone: '+967700000000',
        },
      },
      'login attempt',
    );
    const output = lines.join('');
    for (const secret of [
      'abc.def',
      'secret-cookie',
      'hunter2',
      'rt-123',
      '482913',
      '4111111111111111',
      '0427',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[REDACTED]');
    expect(output).toContain('login attempt');
  });

  it('hides payout destination details', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        req: { body: { details: { accountNumber: 'ACCT-SECRET-1' } } },
        dto: { accountNumber: 'ACCT-SECRET-2', iban: 'IBAN-SECRET-3' },
        row: { encryptedDetails: 'v1.SECRET-4' },
      },
      'destination',
    );
    const output = lines.join('');
    for (const secret of ['SECRET-1', 'SECRET-2', 'SECRET-3', 'SECRET-4']) {
      expect(output).not.toContain(secret);
    }
  });

  it('hides hosted payment page URLs (they carry a bearer token)', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        session: { actionUrl: 'https://pay.example/c/secret-session' },
        out: { redirectUrl: 'https://pay.example/r/secret-2' },
      },
      'checkout',
    );
    const output = lines.join('');
    expect(output).not.toContain('secret-session');
    expect(output).not.toContain('secret-2');
  });
});
