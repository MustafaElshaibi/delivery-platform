import { renderEmail, type EmailBrand } from '../../communications/domain/email-templates.js';
import {
  KEY_OF_CODE_PURPOSE,
  KEY_OF_NOTICE,
  KEY_OF_NOTIFICATION_TYPE,
  TEMPLATE_KEYS,
  templateKey,
} from './template-registry.js';
import { renderText, sampleValues, validateText, variablesOf } from './template-renderer.js';

const def = (key: string) => {
  const d = templateKey(key);
  if (!d) throw new Error(`no key ${key}`);
  return d;
};
const codes = (issues: { code: string }[]) => issues.map((i) => i.code);

describe('variablesOf', () => {
  it('lists plain identifiers once, in order', () => {
    expect(variablesOf('a {{ x }} b {{y}} {{x}}')).toEqual(['x', 'y']);
  });
  it.each([
    '{{#each items}}',
    '{{> partial}}',
    '{{a.b}}',
    '{{a b}}',
    '{{x}',
    '}}{{',
    '{{ {{x}} }}',
    '{{x | upper}}',
    '{{}}',
  ])('refuses %s', (source) => expect(variablesOf(source)).toBeNull());
});

describe('variablesOf with single braces', () => {
  it('keeps lone braces as plain text', () => {
    expect(variablesOf('{{{x}}} and { }')).toEqual(['x']);
  });
});

describe('validateText', () => {
  const order = def('order.accepted');
  it('accepts allowlisted variables', () => {
    expect(validateText(order, 'IN_APP', { title: 'Order {{orderRef}}', body: 'ok' })).toEqual([]);
  });
  it('refuses unknown variables, including prototype names', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'nope']) {
      const issues = validateText(order, 'IN_APP', { title: 't', body: `x {{${name}}}` });
      expect(codes(issues)).toContain('UNKNOWN_VARIABLE');
    }
  });
  it('refuses block syntax', () => {
    const issues = validateText(order, 'IN_APP', { title: 't', body: '{{#each x}}a{{/each}}' });
    expect(codes(issues)).toEqual(['SYNTAX']);
  });
  it('keeps sensitive variables off push, in title and body', () => {
    const otp = def('auth.otp');
    expect(codes(validateText(otp, 'SMS', { title: null, body: 'code {{code}}' }))).toEqual([]);
    // push is not a channel of auth.otp, but sensitivity is judged by the channel it is saved for
    const issues = validateText(otp, 'PUSH', { title: '{{code}}', body: '{{code}}' });
    expect(codes(issues).filter((c) => c === 'SENSITIVE_ON_LOCK_SCREEN')).toHaveLength(2);
  });
  it('requires title where the channel has one, forbids it where it has none', () => {
    expect(codes(validateText(order, 'PUSH', { title: null, body: 'x' }))).toContain(
      'TITLE_REQUIRED',
    );
    expect(codes(validateText(def('auth.otp'), 'SMS', { title: 'x', body: '{{code}}' }))).toContain(
      'TITLE_NOT_ALLOWED',
    );
    expect(codes(validateText(order, 'IN_APP', { title: 'a\nb', body: 'x' }))).toContain(
      'TITLE_MULTILINE',
    );
  });
  it('enforces channel length limits', () => {
    expect(codes(validateText(order, 'PUSH', { title: 't', body: 'x'.repeat(179) }))).toContain(
      'TOO_LONG',
    );
    expect(codes(validateText(order, 'PUSH', { title: 'x'.repeat(66), body: 'b' }))).toContain(
      'TOO_LONG',
    );
    expect(codes(validateText(order, 'PUSH', { title: 't', body: 'x'.repeat(178) }))).toEqual([]);
  });
  it('requires the code in code messages', () => {
    expect(codes(validateText(def('auth.otp'), 'SMS', { title: null, body: 'hello' }))).toEqual([
      'MISSING_REQUIRED_VARIABLE',
    ]);
    expect(
      codes(validateText(def('account.email_verification'), 'EMAIL', { title: 't', body: 'b' })),
    ).toContain('MISSING_REQUIRED_VARIABLE');
  });
});

describe('renderText', () => {
  const order = def('order.accepted');
  const values = new Map([['orderRef', 'AB12']]);
  it('substitutes in one pass and never expands values', () => {
    const r = renderText(
      order,
      'IN_APP',
      'body',
      'Ref {{orderRef}}!',
      new Map([['orderRef', '{{reasonCode}}']]),
    );
    expect(r).toEqual({ ok: true, text: 'Ref {{reasonCode}}!' });
  });
  it('renders an absent optional value as empty, an absent required one as a failure', () => {
    expect(renderText(order, 'IN_APP', 'body', 'a{{reasonCode}}b', values)).toEqual({
      ok: true,
      text: 'ab',
    });
    expect(renderText(order, 'IN_APP', 'body', '{{orderRef}}', new Map()).ok).toBe(false);
  });
  it('escapes the text and the values for html', () => {
    const r = renderText(
      order,
      'EMAIL',
      'body',
      '<b>{{orderRef}}</b>',
      new Map([['orderRef', '<script>']]),
      {
        escape: 'html',
      },
    );
    expect(r).toEqual({ ok: true, text: '&#60;b&#62;&#60;script&#62;&#60;/b&#62;' });
  });
  it('fails closed on a sensitive variable on push and on unknown variables', () => {
    expect(
      renderText(def('auth.otp'), 'PUSH', 'body', '{{code}}', new Map([['code', '1']])),
    ).toMatchObject({
      ok: false,
      reason: 'SENSITIVE',
    });
    expect(renderText(order, 'IN_APP', 'body', '{{constructor}}', values).ok).toBe(false);
    expect(renderText(order, 'IN_APP', 'body', '{{#each x}}', values)).toMatchObject({
      reason: 'SYNTAX',
    });
  });
  it('keeps titles on one line and refuses over-long output', () => {
    expect(
      renderText(order, 'IN_APP', 'title', 'a{{orderRef}}', new Map([['orderRef', 'x\r\ny']])),
    ).toEqual({
      ok: true,
      text: 'ax y',
    });
    expect(
      renderText(order, 'PUSH', 'body', '{{orderRef}}', new Map([['orderRef', 'x'.repeat(200)]])),
    ).toMatchObject({ ok: false, reason: 'TOO_LONG' });
  });
});

describe('registry', () => {
  it('has unique keys; every built-in passes its own validation', () => {
    expect(new Set(TEMPLATE_KEYS.map((k) => k.key)).size).toBe(TEMPLATE_KEYS.length);
    for (const k of TEMPLATE_KEYS) {
      for (const [channel, locales] of Object.entries(k.builtIn ?? {})) {
        for (const text of Object.values(locales)) {
          expect(
            validateText(k, channel as 'EMAIL', { title: text.title ?? null, body: text.body }),
          ).toEqual([]);
        }
      }
    }
  });
  it('maps every notification type, code purpose and notice to a key', () => {
    for (const key of [
      ...KEY_OF_NOTIFICATION_TYPE.values(),
      ...KEY_OF_CODE_PURPOSE.values(),
      ...KEY_OF_NOTICE.values(),
    ]) {
      expect(templateKey(key)).toBeDefined();
    }
    expect(KEY_OF_NOTIFICATION_TYPE.size).toBe(27);
  });
  it('declares no sensitive variable on a push-capable key', () => {
    for (const k of TEMPLATE_KEYS.filter((x) => x.channels.includes('PUSH'))) {
      expect(k.variables.filter((x) => x.sensitive)).toEqual([]);
    }
  });
  it('keeps built-in email text equal to what the email renderer produces today', () => {
    const brand: EmailBrand = {
      nameAr: 'وصّل',
      nameEn: 'Wassel',
      merchantPortalNameAr: 'م',
      merchantPortalNameEn: 'M',
      adminPortalNameAr: 'ا',
      adminPortalNameEn: 'A',
      supportEmail: null,
    };
    const lines = (text: string) => text.split('\n').filter(Boolean);
    const cases: [string, Parameters<typeof renderEmail>[0]][] = [
      ['account.email_verification', { kind: 'code', purpose: 'VERIFY_EMAIL', code: '111' }],
      ['account.password_reset_code', { kind: 'code', purpose: 'PASSWORD_RESET', code: '111' }],
      ['account.password_changed', { kind: 'account_notice', notice: 'PASSWORD_CHANGED' }],
      ['account.email_changed', { kind: 'account_notice', notice: 'EMAIL_CHANGED' }],
      ['account.phone_changed', { kind: 'account_notice', notice: 'PHONE_CHANGED' }],
      ['account.second_factor_removed', { kind: 'account_notice', notice: 'MFA_RESET' }],
      ['account.second_factor_added', { kind: 'account_notice', notice: 'MFA_ENABLED' }],
      ['account.second_factor_turned_off', { kind: 'account_notice', notice: 'MFA_DISABLED' }],
    ];
    for (const [key, template] of cases) {
      const d = def(key);
      const email = renderEmail(template, brand);
      const sample = new Map([['code', '111']]);
      for (const locale of ['ar', 'en'] as const) {
        const built = d.builtIn?.EMAIL?.[locale];
        const title = renderText(d, 'EMAIL', 'title', built?.title ?? '', sample);
        const body = renderText(d, 'EMAIL', 'body', built?.body ?? '', sample);
        if (!title.ok || !body.ok) throw new Error('built-in does not render');
        const half = email.text.split('\n---\n')[locale === 'ar' ? 0 : 1] ?? '';
        expect(lines(half).slice(0, -1)).toEqual([title.text, ...lines(body.text)]);
      }
    }
  });
  it('previews with samples only', () => {
    expect(sampleValues(def('auth.otp')).get('code')).toBe('123456');
  });
});
