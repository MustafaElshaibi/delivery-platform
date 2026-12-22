import { redactMetadata } from './redact-metadata.js';

describe('audit metadata redaction', () => {
  it('censors values under sensitive keys at any depth', () => {
    expect(
      redactMetadata({
        password: 'x',
        nested: { refreshToken: 'y', phone: '+967771234567', iban: 'YE00' },
        list: [{ contactPhone: '1', details: { bank: 'b' } }],
        email: 'a@b.test',
      }),
    ).toEqual({
      password: '[REDACTED]',
      nested: { refreshToken: '[REDACTED]', phone: '[REDACTED]', iban: '[REDACTED]' },
      list: [{ contactPhone: '[REDACTED]', details: '[REDACTED]' }],
      email: '[REDACTED]',
    });
  });

  it('keeps the facts an auditor reads, long amounts and ids included', () => {
    const metadata = {
      from: 'OPEN',
      to: 'RESOLVED',
      amountMinor: '100000000',
      orderId: '0193e7c4-8f3a-7b2c-9d41-5a6b7c8d9e0f',
      count: 3,
      flag: false,
      none: null,
    };
    expect(redactMetadata(metadata)).toEqual(metadata);
  });

  it('gives up safely on very deep values', () => {
    let deep: object = { secretless: 1 };
    for (let i = 0; i < 20; i++) deep = { child: deep };
    expect(JSON.stringify(redactMetadata(deep))).toContain('[REDACTED]');
  });
});
