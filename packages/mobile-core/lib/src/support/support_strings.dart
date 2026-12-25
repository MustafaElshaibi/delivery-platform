import 'package:material_ui/material_ui.dart';

import '../networking/api_failure.dart';

/// Text of the support screens, Arabic first, shared by the customer and courier apps.
class SupportStrings {
  const SupportStrings._(this._v);

  factory SupportStrings.forLocale(Locale locale) =>
      SupportStrings._(locale.languageCode == 'en' ? _en : _ar);

  static SupportStrings of(BuildContext context) =>
      SupportStrings.forLocale(Localizations.localeOf(context));

  final Map<_S, String> _v;
  String _t(_S k) => _v[k]!;

  String get title => _t(_S.title);
  String get newTicket => _t(_S.newTicket);
  String get empty => _t(_S.empty);
  String get loadMore => _t(_S.loadMore);
  String get retry => _t(_S.retry);
  String get category => _t(_S.category);
  String get chooseCategory => _t(_S.chooseCategory);
  String get subject => _t(_S.subject);
  String get subjectRule => _t(_S.subjectRule);
  String get message => _t(_S.message);
  String get messageRule => _t(_S.messageRule);
  String get required => _t(_S.required);
  String get send => _t(_S.send);
  String get aboutOrder => _t(_S.aboutOrder);
  String get viewOrder => _t(_S.viewOrder);
  String get you => _t(_S.you);
  String get support => _t(_S.support);
  String get reply => _t(_S.reply);
  String get sendReply => _t(_S.sendReply);
  String get replyReopens => _t(_S.replyReopens);
  String get closed => _t(_S.closed);
  String get reopenExpired => _t(_S.reopenExpired);

  String number(String n) => _t(_S.numberTpl).replaceAll('{n}', n);

  /// Names of API codes; an unknown code from a newer server is shown as it is.
  String categoryName(String code) => switch (code) {
    'ORDER' => _t(_S.catOrder),
    'DELIVERY' => _t(_S.catDelivery),
    'PAYMENT' => _t(_S.catPayment),
    'ACCOUNT' => _t(_S.catAccount),
    'MERCHANT' => _t(_S.catMerchant),
    'COURIER' => _t(_S.catCourier),
    'OTHER' => _t(_S.catOther),
    _ => code,
  };

  String statusName(String code) => switch (code) {
    'OPEN' => _t(_S.stOpen),
    'IN_PROGRESS' => _t(_S.stInProgress),
    'WAITING_REQUESTER' => _t(_S.stWaiting),
    'RESOLVED' => _t(_S.stResolved),
    'CLOSED' => _t(_S.stClosed),
    _ => code,
  };

  /// What to tell the user about a failed support call; never the server's English message.
  String failure(Object error) => switch (toApiFailure(error)) {
    ServerRejection(:final code, :final requestId) => switch (code) {
      'SUPPORT_TOO_MANY_OPEN_TICKETS' => _t(_S.errTooMany),
      'SUPPORT_HOURLY_LIMIT' => _t(_S.errHourly),
      'SUPPORT_TICKET_NOT_FOUND' => _t(_S.errNotFound),
      'SUPPORT_TICKET_CLOSED' => closed,
      'SUPPORT_TICKET_REOPEN_EXPIRED' => reopenExpired,
      'ORDER_NOT_FOUND' => _t(_S.errOrder),
      'VALIDATION_FAILED' => _t(_S.errValidation),
      'RATE_LIMITED' => _t(_S.errRateLimited),
      'FORBIDDEN' => _t(_S.errForbidden),
      _ => _generic(requestId),
    },
    NetworkUnavailable() => _t(_S.errOffline),
    SessionEnded() => _t(_S.errSession),
    UnexpectedResponse(:final requestId) => _generic(requestId),
    RequestCancelled() => _generic(null),
  };

  String _generic(String? requestId) => requestId == null
      ? _t(_S.errGeneric)
      : '${_t(_S.errGeneric)} (${_t(_S.reference)}: $requestId)';
}

enum _S {
  title,
  newTicket,
  empty,
  loadMore,
  retry,
  category,
  chooseCategory,
  subject,
  subjectRule,
  message,
  messageRule,
  required,
  send,
  aboutOrder,
  viewOrder,
  you,
  support,
  reply,
  sendReply,
  replyReopens,
  closed,
  reopenExpired,
  numberTpl,
  catOrder,
  catDelivery,
  catPayment,
  catAccount,
  catMerchant,
  catCourier,
  catOther,
  stOpen,
  stInProgress,
  stWaiting,
  stResolved,
  stClosed,
  errTooMany,
  errHourly,
  errNotFound,
  errOrder,
  errValidation,
  errRateLimited,
  errForbidden,
  errOffline,
  errSession,
  errGeneric,
  reference,
}

const _ar = <_S, String>{
  _S.title: 'الدعم',
  _S.newTicket: 'طلب دعم جديد',
  _S.empty: 'ليست لديك طلبات دعم.',
  _S.loadMore: 'عرض المزيد',
  _S.retry: 'إعادة المحاولة',
  _S.category: 'نوع المشكلة',
  _S.chooseCategory: 'اختر نوع المشكلة',
  _S.subject: 'الموضوع',
  _S.subjectRule: 'من 3 إلى 140 حرفًا',
  _S.message: 'الرسالة',
  _S.messageRule: 'اكتب رسالة لا تزيد على 4000 حرف',
  _S.required: 'هذا الحقل مطلوب',
  _S.send: 'إرسال',
  _S.aboutOrder: 'بخصوص طلب',
  _S.viewOrder: 'عرض الطلب',
  _S.you: 'أنت',
  _S.support: 'الدعم',
  _S.reply: 'ردّك',
  _S.sendReply: 'إرسال الرد',
  _S.replyReopens: 'إذا رددت فسيُعاد فتح الطلب.',
  _S.closed: 'هذا الطلب مغلق. افتح طلبًا جديدًا إذا احتجت إلى المساعدة.',
  _S.reopenExpired: 'انتهت مهلة إعادة فتح هذا الطلب. افتح طلبًا جديدًا.',
  _S.numberTpl: 'رقم {n}',
  _S.catOrder: 'طلب',
  _S.catDelivery: 'التوصيل',
  _S.catPayment: 'الدفع',
  _S.catAccount: 'الحساب',
  _S.catMerchant: 'المتجر',
  _S.catCourier: 'المندوب',
  _S.catOther: 'أخرى',
  _S.stOpen: 'مفتوح',
  _S.stInProgress: 'قيد المعالجة',
  _S.stWaiting: 'بانتظار ردّك',
  _S.stResolved: 'تم الحل',
  _S.stClosed: 'مغلق',
  _S.errTooMany:
      'لديك أكبر عدد مسموح به من طلبات الدعم المفتوحة. ردّ على أحدها.',
  _S.errHourly:
      'أرسلت رسائل دعم كثيرة خلال وقت قصير. حاول مجددًا بعد ساعة.',
  _S.errNotFound: 'طلب الدعم غير موجود.',
  _S.errOrder: 'لم يُعثر على هذا الطلب.',
  _S.errValidation: 'تحقق من البيانات المدخلة.',
  _S.errRateLimited: 'محاولات كثيرة. انتظر قليلًا ثم حاول من جديد.',
  _S.errForbidden: 'غير مسموح لك بهذا الإجراء.',
  _S.errOffline: 'لا يوجد اتصال بالإنترنت.',
  _S.errSession: 'انتهت الجلسة. سجّل الدخول من جديد.',
  _S.errGeneric: 'تعذّر إتمام العملية. حاول من جديد.',
  _S.reference: 'المرجع',
};

const _en = <_S, String>{
  _S.title: 'Support',
  _S.newTicket: 'New ticket',
  _S.empty: 'You have no support tickets.',
  _S.loadMore: 'Show more',
  _S.retry: 'Try again',
  _S.category: 'What is it about?',
  _S.chooseCategory: 'Choose a category',
  _S.subject: 'Subject',
  _S.subjectRule: '3 to 140 characters',
  _S.message: 'Message',
  _S.messageRule: 'Write a message of at most 4000 characters',
  _S.required: 'This field is required',
  _S.send: 'Send',
  _S.aboutOrder: 'About an order',
  _S.viewOrder: 'View the order',
  _S.you: 'You',
  _S.support: 'Support',
  _S.reply: 'Your reply',
  _S.sendReply: 'Send reply',
  _S.replyReopens: 'Replying reopens this ticket.',
  _S.closed: 'This ticket is closed. Open a new one if you need help.',
  _S.reopenExpired: 'It is too late to reopen this ticket. Open a new one.',
  _S.numberTpl: 'No. {n}',
  _S.catOrder: 'An order',
  _S.catDelivery: 'Delivery',
  _S.catPayment: 'Payment',
  _S.catAccount: 'My account',
  _S.catMerchant: 'A store',
  _S.catCourier: 'A courier',
  _S.catOther: 'Something else',
  _S.stOpen: 'Open',
  _S.stInProgress: 'In progress',
  _S.stWaiting: 'Waiting for your reply',
  _S.stResolved: 'Resolved',
  _S.stClosed: 'Closed',
  _S.errTooMany:
      'You already have the most open tickets allowed. Reply to one of them.',
  _S.errHourly:
      'You sent many support messages in a short time. Try again in an hour.',
  _S.errNotFound: 'This ticket was not found.',
  _S.errOrder: 'This order was not found.',
  _S.errValidation: 'Check what you entered.',
  _S.errRateLimited: 'Too many attempts. Wait a moment and try again.',
  _S.errForbidden: 'You are not allowed to do this.',
  _S.errOffline: 'You are offline.',
  _S.errSession: 'Your session ended. Sign in again.',
  _S.errGeneric: 'That did not work. Please try again.',
  _S.reference: 'Reference',
};
