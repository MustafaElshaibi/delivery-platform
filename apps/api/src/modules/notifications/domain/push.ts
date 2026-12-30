/**
 * Pure rules of the push channel (T-NOTIFY-003, ADR-0039): the text shown when no template is
 * published, the payload, and what each provider outcome means. No Nest, Prisma or SDK imports.
 *
 * Lock-screen safety (plan §17.3): the payload carries a type, ids and a short reference, never
 * a name, address, phone number, amount or code.
 */
import type { TemplateLocale } from './template-registry.js';

/** What the adapter is asked to send (one device). */
export interface PushMessage {
  token: string;
  title: string;
  body: string;
  /** String values only (the provider's `data` map); ids and the type, never personal data. */
  data: Readonly<Record<string, string>>;
  /** Stable per (notification or offer, device): lets a provider that supports it de-duplicate. */
  idempotencyKey: string;
  /** Short-lived messages only: the provider drops it when it cannot deliver it in this time. */
  ttlSeconds?: number;
  /** A newer message with the same key replaces an undelivered one (at most 64 bytes). */
  collapseKey?: string;
  /**
   * Android gets the data map only, so the app builds the notification itself and can give it a
   * channel and a timeout. Apple devices still get `title` and `body` as an alert.
   */
  androidDataOnly?: boolean;
}

export type PushOutcome =
  | { status: 'SENT'; providerMessageId: string }
  /** The provider says this token is unregistered or unreadable: revoke it, do not retry. */
  | { status: 'INVALID_TOKEN'; code: string }
  /** Network, quota, 5xx, an unreachable provider: retry later. */
  | { status: 'TRANSIENT'; code: string }
  /** The provider refuses this message for good (bad payload, wrong credential): do not retry. */
  | { status: 'REJECTED'; code: string };

/**
 * Maps a firebase-admin messaging error code (`messaging/<code>`) to an outcome. The codes are
 * those of `MessagingErrorCode` in firebase-admin 14.6. An unknown code is treated as transient:
 * retrying a few times is cheaper than losing a notification, and the retries are bounded.
 * `invalid-argument` does not say whether the token or the payload is wrong, so from the code
 * alone the token is kept; the FCM adapter revokes it when the response names the token.
 */
export function classifyFcmErrorCode(rawCode: string): Exclude<PushOutcome, { status: 'SENT' }> {
  const code = rawCode.replace(/^messaging\//, '');
  switch (code) {
    case 'registration-token-not-registered':
    case 'invalid-registration-token':
    case 'invalid-recipient':
    case 'installation-id-not-registered':
      return { status: 'INVALID_TOKEN', code };
    case 'invalid-argument':
    case 'invalid-payload':
    case 'invalid-data-payload-key':
    case 'payload-size-limit-exceeded':
    case 'invalid-options':
    case 'invalid-package-name':
    case 'mismatched-credential':
    case 'third-party-auth-error':
    case 'authentication-error':
      return { status: 'REJECTED', code };
    default:
      // server-unavailable, internal-error, message-rate-exceeded, device-message-rate-exceeded,
      // unknown-error and anything new.
      return { status: 'TRANSIENT', code };
  }
}

interface BuiltInPush {
  title: Record<TemplateLocale, string>;
  body: Record<TemplateLocale, string>;
}

const COURIER_APPLICATION_UPDATE = update(
  'تحديث بخصوص طلبك للعمل مندوبًا',
  'An update on your courier application',
);
const STORE_APPLICATION_UPDATE = update(
  'تحديث بخصوص طلب متجرك',
  'An update on your store application',
);
const COURIER_ACCOUNT_UPDATE = update(
  'تحديث بخصوص حسابك كمندوب',
  'An update on your courier account',
);

function update(ar: string, en: string): BuiltInPush {
  return {
    title: { ar, en },
    body: { ar: 'افتح التطبيق للاطلاع.', en: 'Open the app to see it.' },
  };
}

/** Wording used until an administrator publishes a PUSH template for the key (ADR-0037 §8). */
const BUILT_IN: Record<string, BuiltInPush> = {
  ORDER_ACCEPTED: pair('تم قبول طلبك', 'Your order was accepted', 'Order accepted.'),
  ORDER_SCHEDULED_ACCEPTED: pair(
    'قبل المتجر طلبك للموعد الذي اخترته',
    'The store accepted your order for later',
    'It will be prepared for the delivery time you chose.',
  ),
  ORDER_MAY_BE_LATE: pair(
    'قد يتأخر طلبك',
    'Your order may be late',
    'We have not found a courier yet. We are working on it.',
  ),
  ORDER_REJECTED: pair('تم رفض طلبك', 'Your order was declined', 'Order declined.'),
  ORDER_EXPIRED: pair('انتهت مهلة طلبك', 'Your order expired', 'Order expired.'),
  ORDER_CANCELLED: pair('تم إلغاء طلبك', 'Your order was cancelled', 'Order cancelled.'),
  ORDER_REVISED: pair('عدّل المتجر طلبك', 'The store revised your order', 'Order revised.'),
  ORDER_AMENDMENT_REQUESTED: pair(
    'المتجر يطلب موافقتك',
    'The store needs your approval',
    'Approval needed.',
  ),
  ORDER_ON_THE_WAY: pair('طلبك في الطريق', 'Your order is on its way', 'On its way.'),
  ORDER_DELIVERED: pair('تم تسليم طلبك', 'Your order was delivered', 'Order delivered.'),
  ORDER_NOT_DELIVERED: pair(
    'تعذّر تسليم طلبك',
    'Your order could not be delivered',
    'Delivery failed.',
  ),
  DELIVERY_ASSIGNED: pair('توصيل جديد', 'New delivery assigned', 'Delivery assigned.'),
  DELIVERY_HANDOVER_CONFIRMED: pair(
    'تم تأكيد التسليم',
    'Handover confirmed',
    'Handover confirmed.',
  ),
  DELIVERY_COURIER_MESSAGE: pair(
    'رسالة من المندوب',
    'Message from your courier',
    'Open the app to read it.',
  ),
  DELIVERY_CUSTOMER_MESSAGE: pair(
    'رسالة من العميل',
    'Message from the customer',
    'Open the app to read it.',
  ),
  CASH_HAND_IN_TO_CONFIRM: pair(
    'أكّد المبلغ النقدي الذي سلّمته',
    'Confirm the cash you handed in',
    'Open the app to confirm it.',
  ),
  // To the store's members. They have no push yet; the text is here for every type.
  ORDER_AWAITING_ANSWER: pair(
    'طلب بانتظار ردّك',
    'An order is waiting for your answer',
    'Open the portal to answer it.',
  ),
  ORDER_CANCELLED_BY_CUSTOMER: pair(
    'ألغى العميل طلبًا لوقت لاحق',
    'A customer cancelled a later order',
    'Do not prepare it.',
  ),
  ORDER_CANCELLED_BY_SUPPORT: pair(
    'ألغى الدعم طلبًا لوقت لاحق',
    'Support cancelled a later order',
    'Do not prepare it.',
  ),
  DELIVERY_CANCELLED: pair('أُلغي التوصيل', 'Delivery cancelled', 'Delivery cancelled.'),
  ITEM_CLAIM_TO_ANSWER: pair(
    'بلاغ عن صنف يحتاج ردّك',
    'An item report needs your answer',
    'Open the app to answer it.',
  ),
  ITEM_CLAIM_REPLACEMENT_OFFERED: pair(
    'المتجر يعرض إرسال الصنف',
    'The store offers to send the item',
    'Open the app to answer.',
  ),
  ITEM_CLAIM_REPLACEMENT_ACCEPTED: pair(
    'قبل العميل استلام الصنف البديل',
    'The customer accepted a replacement',
    'Open the portal to see it.',
  ),
  ITEM_CLAIM_DECIDED: pair(
    'تم البت في بلاغك',
    'Your item report was decided',
    'Open the app to see it.',
  ),
  SUPPORT_TICKET_REPLIED: pair('رد من الدعم', 'Support replied', 'Open the app to read it.'),
  SUPPORT_TICKET_RESOLVED: pair(
    'تم حل طلب الدعم',
    'Your support request was resolved',
    'Request resolved.',
  ),
  // A courier decision is personal: a locked screen says only that there is an update.
  COURIER_APPLICATION_APPROVED: COURIER_APPLICATION_UPDATE,
  COURIER_APPLICATION_REJECTED: COURIER_APPLICATION_UPDATE,
  COURIER_SUSPENDED: COURIER_ACCOUNT_UPDATE,
  COURIER_REINSTATED: COURIER_ACCOUNT_UPDATE,
  MERCHANT_APPLICATION_APPROVED: STORE_APPLICATION_UPDATE,
  MERCHANT_APPLICATION_REJECTED: STORE_APPLICATION_UPDATE,
  ACCOUNT_CONTACT_CHANGED: pair(
    'تم تغيير بيانات الدخول',
    'Your sign-in details changed',
    'Open the app for details.',
  ),
  ACCOUNT_MFA_ENABLED: pair(
    'تم تغيير أمان حسابك',
    'Your account security changed',
    'Open the app for details.',
  ),
  ACCOUNT_MFA_DISABLED: pair(
    'تم تغيير أمان حسابك',
    'Your account security changed',
    'Open the app for details.',
  ),
  ACCOUNT_RECOVERY_CODES_REPLACED: pair(
    'تم تغيير أمان حسابك',
    'Your account security changed',
    'Open the app for details.',
  ),
  ACCOUNT_MFA_RESET: pair(
    'تم تغيير أمان حسابك',
    'Your account security changed',
    'Open the app for details.',
  ),
};

function pair(ar: string, en: string, enBody: string): BuiltInPush {
  return { title: { ar, en }, body: { ar: ar + '.', en: enBody } };
}

const GENERIC: BuiltInPush = pair('إشعار جديد', 'New notification', 'Open the app for details.');

export function builtInPushText(
  type: string,
  locale: TemplateLocale,
): { title: string; body: string } {
  const text = BUILT_IN[type] ?? GENERIC;
  return { title: text.title[locale], body: text.body[locale] };
}

/** The data map: the type and ids only. Everything else stays in the app (fetched after sign-in). */
export function pushData(
  notificationId: string,
  type: string,
  data: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const out: Record<string, string> = { notificationId, type };
  for (const key of ['orderId', 'deliveryId', 'ticketId', 'handoverId'] as const) {
    const value = data[key];
    if (typeof value === 'string' && value.length > 0) out[key] = value;
  }
  return out;
}

/** `…` plus the last six characters: enough to tell two devices apart, useless to an attacker. */
export const tokenHint = (token: string): string => `…${token.slice(-6)}`;

export const normalizeLocale = (value: string | null | undefined): TemplateLocale =>
  value?.toLowerCase().startsWith('en') ? 'en' : 'ar';

/** The data type of a delivery offer push (T-MOBILE-013). No in-app notification record exists. */
export const OFFER_PUSH_TYPE = 'DELIVERY_OFFER';

/**
 * What an offer push says on a locked screen: that there is an offer, nothing about it. Android
 * apps write their own wording from the data map; this is what Apple devices show.
 */
export function offerPushText(locale: TemplateLocale): { title: string; body: string } {
  return locale === 'en'
    ? { title: 'New delivery offer', body: 'Open the app to answer it.' }
    : { title: 'عرض توصيل جديد', body: 'افتح التطبيق للرد عليه.' };
}

export interface OfferPush {
  offerId: string;
  deliveryId: string;
  courierId: string;
  /** ISO time the offer closes. */
  expiresAt: string;
}

/** Ids and the closing time only; `expiresAt` lets the app remove the notification by itself. */
export function offerPushData(offer: OfferPush): Record<string, string> {
  return {
    type: OFFER_PUSH_TYPE,
    deliveryId: offer.deliveryId,
    offerId: offer.offerId,
    expiresAt: offer.expiresAt,
  };
}

/** One key per offer: a repeated send replaces the first instead of adding a second. */
export const offerCollapseKey = (offerId: string): string => `offer-${offerId}`;
