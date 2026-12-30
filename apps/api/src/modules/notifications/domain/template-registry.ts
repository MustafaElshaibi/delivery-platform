/**
 * The code-defined registry of notification templates (T-NOTIFY-002, ADR-0037).
 *
 * Administrators write the text of a key but can never add a key, a channel or a variable: what
 * can appear in a message is decided here, in code review. A variable marked `sensitive`
 * (personal data, an auth code or token, or money) is refused wherever a phone shows text on a
 * locked screen, which is the PUSH channel.
 */

export const TEMPLATE_CHANNELS = ['IN_APP', 'PUSH', 'EMAIL', 'SMS', 'WHATSAPP'] as const;
export type TemplateChannel = (typeof TEMPLATE_CHANNELS)[number];

export const TEMPLATE_LOCALES = ['ar', 'en'] as const;
export type TemplateLocale = (typeof TEMPLATE_LOCALES)[number];

export const TEMPLATE_SCOPES = ['GLOBAL', 'COUNTRY', 'MARKET'] as const;
export type TemplateScope = (typeof TEMPLATE_SCOPES)[number];

export interface VariableDef {
  name: string;
  /** Personal data, an auth code or token, or money: never on a lock screen. */
  sensitive: boolean;
  /** Every template of the key must use it (a code message without its code is useless). */
  mustUse?: boolean;
  /** An absent optional value renders as empty text; an absent required one makes the text unusable. */
  optional?: boolean;
  description: string;
  /** What the preview shows. Never real data. */
  sample: string;
}

export interface BuiltInText {
  title?: string;
  body: string;
}

export interface TemplateKeyDef {
  key: string;
  description: string;
  channels: readonly TemplateChannel[];
  variables: readonly VariableDef[];
  /**
   * The text the code produces today, shown in the console as "built-in" and never edited. Absent
   * where the clients render the words themselves (in-app and push).
   */
  builtIn?: Partial<Record<TemplateChannel, Partial<Record<TemplateLocale, BuiltInText>>>>;
}

/** Limits per channel, in characters (of the source text and of the rendered text). */
export const CHANNEL_LIMITS: Record<
  TemplateChannel,
  { title: number | null; body: number; titleRequired: boolean }
> = {
  IN_APP: { title: 100, body: 500, titleRequired: true },
  PUSH: { title: 65, body: 178, titleRequired: true },
  EMAIL: { title: 150, body: 5000, titleRequired: true },
  SMS: { title: null, body: 320, titleRequired: false },
  WHATSAPP: { title: null, body: 1024, titleRequired: false },
};

/** Channels whose text can appear on a locked screen: no sensitive variable may be used. */
export const LOCK_SCREEN_CHANNELS: readonly TemplateChannel[] = ['PUSH'];

const v = (
  name: string,
  sample: string,
  description: string,
  options: { sensitive?: boolean; optional?: boolean; mustUse?: boolean } = {},
): VariableDef => ({
  name,
  sample,
  description,
  sensitive: options.sensitive ?? false,
  ...(options.optional ? { optional: true } : {}),
  ...(options.mustUse ? { mustUse: true } : {}),
});

const CODE = v('code', '123456', 'The one-time code', { sensitive: true, mustUse: true });
const ORDER_REF = v('orderRef', '48213907', 'The order number (not the order id)');
const REASON = v('reasonCode', 'OUT_OF_STOCK', 'Machine reason code, when there is one', {
  optional: true,
});
const DELIVERY_REF = v('deliveryRef', 'E5F6A7B8', 'Short reference of the delivery');
const TICKET_REF = v('ticketRef', '1024', 'The support ticket number');
const PLATFORM = v('platformName', 'Wassel', 'The platform name from the branding');

const APP_CHANNELS = ['IN_APP', 'PUSH'] as const;
const orderKey = (key: string, description: string): TemplateKeyDef => ({
  key,
  description,
  channels: APP_CHANNELS,
  variables: [ORDER_REF, REASON],
});
const deliveryKey = (key: string, description: string): TemplateKeyDef => ({
  key,
  description,
  channels: APP_CHANNELS,
  variables: [DELIVERY_REF],
});

const CODE_LINE = {
  ar: 'استخدم هذا الرمز خلال 10 دقائق. لا تشاركه مع أي شخص.',
  en: 'Use this code within 10 minutes. Do not share it with anyone.',
};

const codeEmailKey = (
  key: string,
  description: string,
  ar: string,
  en: string,
): TemplateKeyDef => ({
  key,
  description,
  channels: ['EMAIL'],
  variables: [CODE, PLATFORM],
  builtIn: {
    EMAIL: {
      ar: { title: ar, body: `${CODE_LINE.ar}\n{{code}}` },
      en: { title: en, body: `${CODE_LINE.en}\n{{code}}` },
    },
  },
});

const SUPPORT_LINE = {
  ar: 'إن لم تكن أنت من فعل ذلك فتواصل مع الدعم فورًا.',
  en: 'If this was not you, contact support at once.',
};

const notice = (
  key: string,
  description: string,
  ar: [string, string],
  en: [string, string],
): TemplateKeyDef => ({
  key,
  description,
  channels: ['EMAIL'],
  variables: [PLATFORM],
  builtIn: {
    EMAIL: {
      ar: { title: ar[0], body: `${ar[1]}\n${SUPPORT_LINE.ar}` },
      en: { title: en[0], body: `${en[1]}\n${SUPPORT_LINE.en}` },
    },
  },
});

/** Courier and store-application decisions and account notices carry no variable: the staff's reason never leaves the platform. */
const courierKey = (key: string, description: string): TemplateKeyDef => ({
  key,
  description,
  channels: APP_CHANNELS,
  variables: [],
});

const ticketKey = (key: string, description: string): TemplateKeyDef => ({
  key,
  description,
  channels: APP_CHANNELS,
  // The number only: a ticket's subject and messages never leave the application.
  variables: [TICKET_REF],
});

/** Every message the system sends today: the in-app types, the emails and the SMS code. */
export const TEMPLATE_KEYS: readonly TemplateKeyDef[] = [
  orderKey('order.accepted', 'The store accepted the customer’s order'),
  orderKey('order.accepted_later', 'The store accepted an order for a later time'),
  orderKey('order.may_be_late', 'No courier yet for an order for a later time'),
  orderKey('order.rejected', 'The store rejected the customer’s order'),
  orderKey('order.expired', 'The order expired before the store answered'),
  orderKey('order.cancelled', 'The order was cancelled by staff'),
  orderKey('order.revised', 'The store revised the order before accepting'),
  orderKey('order.amendment_requested', 'The store asks the customer to approve a change'),
  orderKey('order.awaiting_answer', 'The store has not answered an order yet'),
  orderKey('order.on_the_way', 'The courier picked the order up'),
  orderKey('order.delivered', 'The order was delivered'),
  orderKey('order.not_delivered', 'The order could not be delivered'),
  deliveryKey('delivery.assigned', 'Operations assigned a delivery to the courier'),
  deliveryKey('delivery.handover_confirmed', 'Support confirmed the handover to the courier'),
  deliveryKey('delivery.cancelled', 'Staff cancelled the delivery before pickup'),
  orderKey('claim.to_answer', 'A wrong or missing item was reported'),
  orderKey('claim.replacement_offered', 'The store offers to send the reported item'),
  orderKey('claim.replacement_accepted', 'The customer accepted a replacement item'),
  orderKey('claim.decided', 'A wrong or missing item report was decided'),
  orderKey('delivery.courier_message', 'The courier wrote to the customer'),
  deliveryKey('delivery.customer_message', 'The customer wrote to the courier'),
  courierKey('courier.cash_to_confirm', 'Finance recorded cash the courier handed in'),
  ticketKey('support.ticket_replied', 'Support replied to a ticket'),
  ticketKey('support.ticket_resolved', 'Support resolved a ticket'),
  courierKey('courier.application_approved', 'Operations approved a courier application'),
  courierKey('courier.application_rejected', 'Operations rejected a courier application'),
  courierKey('courier.suspended', 'Operations suspended a courier'),
  courierKey('courier.reinstated', 'Operations reactivated a suspended courier'),
  courierKey('merchant.application_approved', 'Staff approved a store application'),
  courierKey('merchant.application_rejected', 'Staff rejected a store application'),
  courierKey('account.contact_changed', 'The phone number or email of the account was changed'),
  courierKey('account.mfa_reset', 'Support removed the second sign-in step of the account'),
  courierKey('account.mfa_enabled', 'A second sign-in step was added to the account'),
  courierKey('account.mfa_disabled', 'The holder turned the second sign-in step off'),
  courierKey('account.recovery_codes_replaced', 'The recovery codes of the account were replaced'),
  {
    key: 'auth.otp',
    description: 'One-time code by SMS or WhatsApp',
    channels: ['SMS', 'WHATSAPP'],
    variables: [CODE, PLATFORM],
    builtIn: {
      SMS: {
        ar: { body: 'رمز وصّل: {{code}}\nWassel code: {{code}}' },
        en: { body: 'رمز وصّل: {{code}}\nWassel code: {{code}}' },
      },
    },
  },
  codeEmailKey(
    'account.email_verification',
    'Code to confirm an email address',
    'تأكيد بريدك الإلكتروني',
    'Confirm your email',
  ),
  codeEmailKey(
    'account.email_change',
    'Code to confirm a new email address',
    'تأكيد بريدك الإلكتروني الجديد',
    'Confirm your new email',
  ),
  codeEmailKey(
    'account.password_reset_code',
    'Code to set a new password',
    'رمز تعيين كلمة المرور',
    'Your password code',
  ),
  codeEmailKey(
    'account.invitation_code',
    'Code to accept an invitation',
    'رمز قبول الدعوة',
    'Your invitation code',
  ),
  notice(
    'account.password_changed',
    'Notice that the password was changed',
    ['تم تغيير كلمة المرور', 'تم تغيير كلمة مرور حسابك.'],
    ['Your password was changed', 'The password of your account was changed.'],
  ),
  notice(
    'account.password_reset',
    'Notice that the password was reset',
    ['تمت إعادة تعيين كلمة المرور', 'تمت إعادة تعيين كلمة مرور حسابك وتسجيل خروج كل الأجهزة.'],
    [
      'Your password was reset',
      'The password of your account was reset and every device was signed out.',
    ],
  ),
  notice(
    'account.phone_changed',
    'Notice that the phone number was changed',
    ['تم تغيير رقم هاتف حسابك', 'تم تغيير رقم الهاتف المسجل في حسابك.'],
    ['Your account phone number was changed', 'The phone number of your account was changed.'],
  ),
  notice(
    'account.second_factor_added',
    'Notice that a second sign-in step was added',
    ['أضيفت خطوة تحقق ثانية إلى حسابك', 'أضيف تطبيق مصادقة إلى تسجيل الدخول في حسابك.'],
    [
      'A second sign-in step was added',
      'An authenticator app was added to the sign-in of your account.',
    ],
  ),
  notice(
    'account.second_factor_turned_off',
    'Notice that the second sign-in step was turned off',
    ['أوقفت خطوة التحقق الثانية', 'أوقفت خطوة التحقق الثانية في حسابك.'],
    [
      'Your second sign-in step was turned off',
      'The second sign-in step of your account was turned off.',
    ],
  ),
  notice(
    'account.second_factor_removed',
    'Notice that support removed the second sign-in step',
    [
      'تمت إزالة خطوة التحقق الثانية',
      'أزال فريق الدعم خطوة التحقق الثانية من حسابك وسُجّل خروج كل الأجهزة. سجّل الدخول وأعد إعدادها.',
    ],
    [
      'Your second sign-in step was removed',
      'Support removed the second sign-in step of your account and signed out every device. Sign in and set it up again.',
    ],
  ),
  notice(
    'account.email_changed',
    'Notice sent to the former email address',
    ['تم تغيير بريد حسابك', 'لم يعد هذا العنوان بريد حسابك.'],
    ['Your account email was changed', 'This address is no longer the email of your account.'],
  ),
  {
    key: 'merchant.invitation',
    description: 'Invitation of a person to work with a merchant',
    channels: ['EMAIL'],
    variables: [
      v('merchantName', 'Sample Store', 'Name of the merchant in the email’s language'),
      v('portalName', 'Wassel Merchant', 'Name of the merchant portal'),
      v('code', 'SAMPLE-TOKEN', 'The invitation code', { sensitive: true, mustUse: true }),
      v('expiresAt', '2030-01-01 12:00 UTC', 'When the invitation expires'),
      v('link', 'https://merchant.example/accept', 'Link to accept, when configured', {
        sensitive: true,
        optional: true,
      }),
      PLATFORM,
    ],
    builtIn: {
      EMAIL: {
        ar: {
          title: 'دعوة للانضمام إلى {{merchantName}}',
          body: 'تمت دعوتك للعمل مع {{merchantName}} في {{portalName}}.\nرمز الدعوة صالح حتى {{expiresAt}} ويُستخدم مرة واحدة.\n{{code}}\n{{link}}',
        },
        en: {
          title: 'Invitation to join {{merchantName}}',
          body: 'You are invited to work with {{merchantName}} on {{portalName}}.\nThe invitation code works once, until {{expiresAt}}.\n{{code}}\n{{link}}',
        },
      },
    },
  },
  {
    key: 'staff.invitation',
    description: 'Staff account created',
    channels: ['EMAIL'],
    variables: [
      v('portalName', 'Wassel Admin', 'Name of the admin console'),
      v('link', 'https://admin.example/reset', 'Link to the console, when configured', {
        optional: true,
      }),
      PLATFORM,
    ],
    builtIn: {
      EMAIL: {
        ar: {
          title: 'تم إنشاء حسابك في {{portalName}}',
          body: 'لتعيين كلمة المرور افتح صفحة إعادة تعيين كلمة المرور واطلب رمزًا بهذا البريد.\n{{link}}',
        },
        en: {
          title: 'Your {{portalName}} account is ready',
          body: 'To set your password, open the password reset page and request a code for this email.\n{{link}}',
        },
      },
    },
  },
];

const BY_KEY = new Map(TEMPLATE_KEYS.map((k) => [k.key, k] as const));

export const templateKey = (key: string): TemplateKeyDef | undefined => BY_KEY.get(key);

/** The notification type (T-NOTIFY-001) to its template key. */
export const KEY_OF_NOTIFICATION_TYPE: ReadonlyMap<string, string> = new Map([
  ['ORDER_ACCEPTED', 'order.accepted'],
  ['ORDER_SCHEDULED_ACCEPTED', 'order.accepted_later'],
  ['ORDER_MAY_BE_LATE', 'order.may_be_late'],
  ['ORDER_REJECTED', 'order.rejected'],
  ['ORDER_EXPIRED', 'order.expired'],
  ['ORDER_CANCELLED', 'order.cancelled'],
  ['ORDER_REVISED', 'order.revised'],
  ['ORDER_AMENDMENT_REQUESTED', 'order.amendment_requested'],
  ['ORDER_AWAITING_ANSWER', 'order.awaiting_answer'],
  ['ORDER_ON_THE_WAY', 'order.on_the_way'],
  ['ORDER_DELIVERED', 'order.delivered'],
  ['ORDER_NOT_DELIVERED', 'order.not_delivered'],
  ['DELIVERY_ASSIGNED', 'delivery.assigned'],
  ['DELIVERY_HANDOVER_CONFIRMED', 'delivery.handover_confirmed'],
  ['DELIVERY_CANCELLED', 'delivery.cancelled'],
  ['ITEM_CLAIM_TO_ANSWER', 'claim.to_answer'],
  ['ITEM_CLAIM_REPLACEMENT_OFFERED', 'claim.replacement_offered'],
  ['ITEM_CLAIM_REPLACEMENT_ACCEPTED', 'claim.replacement_accepted'],
  ['ITEM_CLAIM_DECIDED', 'claim.decided'],
  ['DELIVERY_COURIER_MESSAGE', 'delivery.courier_message'],
  ['DELIVERY_CUSTOMER_MESSAGE', 'delivery.customer_message'],
  ['CASH_HAND_IN_TO_CONFIRM', 'courier.cash_to_confirm'],
  ['SUPPORT_TICKET_REPLIED', 'support.ticket_replied'],
  ['SUPPORT_TICKET_RESOLVED', 'support.ticket_resolved'],
  ['COURIER_APPLICATION_APPROVED', 'courier.application_approved'],
  ['COURIER_APPLICATION_REJECTED', 'courier.application_rejected'],
  ['COURIER_SUSPENDED', 'courier.suspended'],
  ['COURIER_REINSTATED', 'courier.reinstated'],
  ['MERCHANT_APPLICATION_APPROVED', 'merchant.application_approved'],
  ['MERCHANT_APPLICATION_REJECTED', 'merchant.application_rejected'],
  ['ACCOUNT_CONTACT_CHANGED', 'account.contact_changed'],
  ['ACCOUNT_MFA_RESET', 'account.mfa_reset'],
  ['ACCOUNT_MFA_ENABLED', 'account.mfa_enabled'],
  ['ACCOUNT_MFA_DISABLED', 'account.mfa_disabled'],
  ['ACCOUNT_RECOVERY_CODES_REPLACED', 'account.recovery_codes_replaced'],
]);

/** The email code purposes to their template keys. */
export const KEY_OF_CODE_PURPOSE: ReadonlyMap<string, string> = new Map([
  ['VERIFY_EMAIL', 'account.email_verification'],
  ['CHANGE_EMAIL', 'account.email_change'],
  ['PASSWORD_RESET', 'account.password_reset_code'],
  ['ACCEPT_INVITATION', 'account.invitation_code'],
]);

/** The account notices to their template keys. */
export const KEY_OF_NOTICE: ReadonlyMap<string, string> = new Map([
  ['PASSWORD_CHANGED', 'account.password_changed'],
  ['PASSWORD_RESET', 'account.password_reset'],
  ['EMAIL_CHANGED', 'account.email_changed'],
  ['PHONE_CHANGED', 'account.phone_changed'],
  ['MFA_RESET', 'account.second_factor_removed'],
  ['MFA_ENABLED', 'account.second_factor_added'],
  ['MFA_DISABLED', 'account.second_factor_turned_off'],
]);
