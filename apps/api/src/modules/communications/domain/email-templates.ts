/**
 * Transactional email texts (T-NOTIFY-004). Every email carries Arabic then English, because no
 * language preference is stored for an account. Names come from the branding (T-BRAND-002).
 */
export type CodePurpose = 'VERIFY_EMAIL' | 'CHANGE_EMAIL' | 'PASSWORD_RESET' | 'ACCEPT_INVITATION';
export type AccountNotice =
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET'
  | 'EMAIL_CHANGED'
  | 'PHONE_CHANGED'
  | 'MFA_RESET'
  | 'MFA_ENABLED'
  | 'MFA_DISABLED';

export type EmailTemplate =
  | { kind: 'code'; purpose: string; code: string }
  | {
      kind: 'merchant_invitation';
      merchantNameAr: string;
      merchantNameEn: string;
      token: string;
      expiresAt: Date;
      link: string | null;
    }
  | { kind: 'staff_invitation'; link: string | null }
  | { kind: 'account_notice'; notice: AccountNotice };

export interface EmailBrand {
  nameAr: string;
  nameEn: string;
  merchantPortalNameAr: string;
  merchantPortalNameEn: string;
  adminPortalNameAr: string;
  adminPortalNameEn: string;
  supportEmail: string | null;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

interface Block {
  title: string;
  lines: string[];
  /** A code or token to copy, shown on its own line. */
  value?: string | undefined;
  link?: string | undefined;
}

const CODE_TITLES: Record<CodePurpose, [ar: string, en: string]> = {
  VERIFY_EMAIL: ['تأكيد بريدك الإلكتروني', 'Confirm your email'],
  CHANGE_EMAIL: ['تأكيد بريدك الإلكتروني الجديد', 'Confirm your new email'],
  PASSWORD_RESET: ['رمز تعيين كلمة المرور', 'Your password code'],
  ACCEPT_INVITATION: ['رمز قبول الدعوة', 'Your invitation code'],
};

type TitleAndLine = [title: string, line: string];
const NOTICES: Record<AccountNotice, { ar: TitleAndLine; en: TitleAndLine }> = {
  PASSWORD_CHANGED: {
    ar: ['تم تغيير كلمة المرور', 'تم تغيير كلمة مرور حسابك.'],
    en: ['Your password was changed', 'The password of your account was changed.'],
  },
  PASSWORD_RESET: {
    ar: ['تمت إعادة تعيين كلمة المرور', 'تمت إعادة تعيين كلمة مرور حسابك وتسجيل خروج كل الأجهزة.'],
    en: [
      'Your password was reset',
      'The password of your account was reset and every device was signed out.',
    ],
  },
  EMAIL_CHANGED: {
    ar: ['تم تغيير بريد حسابك', 'لم يعد هذا العنوان بريد حسابك.'],
    en: ['Your account email was changed', 'This address is no longer the email of your account.'],
  },
  PHONE_CHANGED: {
    ar: ['تم تغيير رقم هاتف حسابك', 'تم تغيير رقم الهاتف المسجل في حسابك.'],
    en: ['Your account phone number was changed', 'The phone number of your account was changed.'],
  },
  MFA_ENABLED: {
    ar: ['أضيفت خطوة تحقق ثانية إلى حسابك', 'أضيف تطبيق مصادقة إلى تسجيل الدخول في حسابك.'],
    en: [
      'A second sign-in step was added',
      'An authenticator app was added to the sign-in of your account.',
    ],
  },
  MFA_DISABLED: {
    ar: ['أوقفت خطوة التحقق الثانية', 'أوقفت خطوة التحقق الثانية في حسابك.'],
    en: [
      'Your second sign-in step was turned off',
      'The second sign-in step of your account was turned off.',
    ],
  },
  MFA_RESET: {
    ar: [
      'تمت إزالة خطوة التحقق الثانية',
      'أزال فريق الدعم خطوة التحقق الثانية من حسابك وسُجّل خروج كل الأجهزة. سجّل الدخول وأعد إعدادها.',
    ],
    en: [
      'Your second sign-in step was removed',
      'Support removed the second sign-in step of your account and signed out every device. Sign in and set it up again.',
    ],
  },
};

/** Text of one language written by an administrator (T-NOTIFY-002); replaces the built-in block. */
export interface EmailTextOverride {
  title: string;
  /** One paragraph per line. */
  body: string;
}
export type EmailOverrides = Partial<Record<'ar' | 'en', EmailTextOverride>>;

function blocks(template: EmailTemplate, brand: EmailBrand): { ar: Block; en: Block } {
  switch (template.kind) {
    case 'code': {
      const [ar, en] = CODE_TITLES[template.purpose as CodePurpose] ?? ['رمز التحقق', 'Your code'];
      const value = template.code;
      return {
        ar: { title: ar, lines: ['استخدم هذا الرمز خلال 10 دقائق. لا تشاركه مع أي شخص.'], value },
        en: {
          title: en,
          lines: ['Use this code within 10 minutes. Do not share it with anyone.'],
          value,
        },
      };
    }
    case 'merchant_invitation': {
      const until = `${template.expiresAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
      const value = template.token;
      const link = template.link ?? undefined;
      return {
        ar: {
          title: `دعوة للانضمام إلى ${template.merchantNameAr}`,
          lines: [
            `تمت دعوتك للعمل مع ${template.merchantNameAr} في ${brand.merchantPortalNameAr}.`,
            `رمز الدعوة صالح حتى ${until} ويُستخدم مرة واحدة.`,
          ],
          value,
          link,
        },
        en: {
          title: `Invitation to join ${template.merchantNameEn}`,
          lines: [
            `You are invited to work with ${template.merchantNameEn} on ${brand.merchantPortalNameEn}.`,
            `The invitation code works once, until ${until}.`,
          ],
          value,
          link,
        },
      };
    }
    case 'staff_invitation': {
      const link = template.link ?? undefined;
      return {
        ar: {
          title: `تم إنشاء حسابك في ${brand.adminPortalNameAr}`,
          lines: ['لتعيين كلمة المرور افتح صفحة إعادة تعيين كلمة المرور واطلب رمزًا بهذا البريد.'],
          link,
        },
        en: {
          title: `Your ${brand.adminPortalNameEn} account is ready`,
          lines: [
            'To set your password, open the password reset page and request a code for this email.',
          ],
          link,
        },
      };
    }
    case 'account_notice': {
      const { ar, en } = NOTICES[template.notice];
      return {
        ar: { title: ar[0], lines: [ar[1], 'إن لم تكن أنت من فعل ذلك فتواصل مع الدعم فورًا.'] },
        en: { title: en[0], lines: [en[1], 'If this was not you, contact support at once.'] },
      };
    }
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0).toString()};`);

/** Header values never carry line breaks, whatever a merchant or brand name contains. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ');

const htmlBlock = (b: Block, lang: 'ar' | 'en', brandName: string) =>
  [
    `<div lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">`,
    `<h2>${escapeHtml(b.title)}</h2>`,
    ...b.lines.map((l) => `<p>${escapeHtml(l)}</p>`),
    b.value
      ? `<p dir="ltr" style="font-size:20px;font-family:monospace">${escapeHtml(b.value)}</p>`
      : '',
    b.link ? `<p dir="ltr"><a href="${escapeHtml(b.link)}">${escapeHtml(b.link)}</a></p>` : '',
    `<p>${escapeHtml(brandName)}</p>`,
    '</div>',
  ].join('');

const textBlock = (b: Block, brandName: string) =>
  [b.title, ...b.lines, b.value, b.link, brandName].filter(Boolean).join('\n');

/**
 * Each language is its own block, so a template published for one language replaces only that
 * block; without overrides the output is exactly the built-in email.
 */
export function renderEmail(
  template: EmailTemplate,
  brand: EmailBrand,
  overrides: EmailOverrides = {},
): RenderedEmail {
  const built = blocks(template, brand);
  const replace = (block: Block, override: EmailTextOverride | undefined): Block =>
    override
      ? {
          title: override.title,
          lines: override.body.split(/\r?\n/).filter((line) => line.trim().length > 0),
        }
      : block;
  const ar = replace(built.ar, overrides.ar);
  const en = replace(built.en, overrides.en);
  const support = brand.supportEmail;
  return {
    subject: oneLine(`${ar.title} | ${en.title} - ${brand.nameEn}`),
    text: [textBlock(ar, brand.nameAr), '---', textBlock(en, brand.nameEn), support]
      .filter(Boolean)
      .join('\n\n'),
    html: [
      '<!doctype html><meta charset="utf-8">',
      htmlBlock(ar, 'ar', brand.nameAr),
      '<hr>',
      htmlBlock(en, 'en', brand.nameEn),
      support ? `<p>${escapeHtml(support)}</p>` : '',
    ].join(''),
  };
}
