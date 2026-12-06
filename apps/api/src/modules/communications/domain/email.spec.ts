import { openFromOutbox, sealForOutbox } from '../../../common/security/outbox-seal.js';
import { type EmailBrand, renderEmail } from './email-templates.js';
import { classifySmtpError } from './smtp-outcome.js';

const brand: EmailBrand = {
  nameAr: 'اسم',
  nameEn: 'Brand',
  merchantPortalNameAr: 'بوابة',
  merchantPortalNameEn: 'Portal',
  adminPortalNameAr: 'إدارة',
  adminPortalNameEn: 'Console',
  supportEmail: 'help@example.test',
};

describe('email templates', () => {
  it('writes Arabic and English with the branded names', () => {
    const mail = renderEmail({ kind: 'code', purpose: 'PASSWORD_RESET', code: '123456' }, brand);
    expect(mail.subject).toContain('Your password code - Brand');
    expect(mail.text).toContain('اسم');
    expect(mail.text.match(/123456/g)).toHaveLength(2);
    expect(mail.text).toContain('help@example.test');
    expect(mail.html).toContain('dir="rtl"');
  });

  it('escapes names in HTML and keeps the subject on one line', () => {
    const mail = renderEmail(
      {
        kind: 'merchant_invitation',
        merchantNameAr: 'متجر',
        merchantNameEn: '<b>x</b>\r\nBcc: a@b.test',
        token: 'tok',
        expiresAt: new Date('2026-01-02T03:04:00Z'),
        link: null,
      },
      brand,
    );
    expect(mail.html).not.toContain('<b>');
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toContain('2026-01-02 03:04 UTC');
  });
});

describe('classifySmtpError', () => {
  it.each([
    [{ responseCode: 451 }, 'RETRYABLE'],
    [{ responseCode: 550 }, 'REJECTED'],
    [{ code: 'EAUTH' }, 'REJECTED'],
    [{ code: 'ESOCKET', message: 'connect ECONNREFUSED 127.0.0.1:1' }, 'RETRYABLE'],
    [{ code: 'ETIMEDOUT', message: 'Greeting never received' }, 'RETRYABLE'],
    [{ code: 'EDNS', message: 'getaddrinfo ENOTFOUND x' }, 'RETRYABLE'],
    [{ code: 'ETIMEDOUT', message: 'Timeout' }, 'UNKNOWN'],
    [{ code: 'ECONNECTION', message: 'Connection closed unexpectedly' }, 'UNKNOWN'],
  ])('%j is %s', (error, outcome) => {
    expect(classifySmtpError(error).outcome).toBe(outcome);
  });
});

describe('sealForOutbox', () => {
  it('round-trips without keeping the value in clear', () => {
    const sealed = sealForOutbox('server secret', 'token-value');
    expect(sealed).not.toContain('token-value');
    expect(openFromOutbox('server secret', sealed)).toBe('token-value');
    expect(() => openFromOutbox('another secret', sealed)).toThrow();
  });
});
