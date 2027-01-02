import 'package:material_ui/material_ui.dart';

/// Texts of paying online (T-PAYMENT-010).
class PaymentStrings {
  const PaymentStrings._({
    required this.howToPay,
    required this.card,
    required this.cardNote,
    required this.notNow,
    required this.orderAndPay,
    required this.title,
    required this.explain,
    required String payBeforeTpl,
    required this.payNow,
    required this.failed,
    required this.confirming,
    required this.exhausted,
    required this.windowClosed,
    required this.notOpen,
    required this.startRefused,
    required this.cannotOpen,
    required this.paidOnline,
    required this.paidByCard,
  }) : _payBefore = payBeforeTpl;

  final String howToPay;
  final String card;
  final String cardNote;
  final String notNow;
  final String orderAndPay;
  final String title;
  final String explain;
  final String _payBefore;
  final String payNow;
  final String failed;
  final String confirming;
  final String exhausted;
  final String windowClosed;
  final String notOpen;
  final String startRefused;
  final String cannotOpen;
  final String paidOnline;

  /// The provider has confirmed the money.
  final String paidByCard;

  String payBefore(String time) => _payBefore.replaceFirst('{time}', time);

  /// The refusals of starting a payment; null for any other code.
  String? forCode(String code) => switch (code) {
    'PAYMENT_WINDOW_CLOSED' => windowClosed,
    'PAYMENT_ATTEMPTS_EXHAUSTED' => exhausted,
    'PAYMENT_NOT_OPEN' => notOpen,
    'PAYMENT_START_REFUSED' => startRefused,
    'PAYMENT_METHOD_UNAVAILABLE' => notNow,
    'PAYMENT_IN_PROGRESS' ||
    'PAYMENT_NEEDS_REVIEW' ||
    'PAYMENT_START_UNCERTAIN' => confirming,
    _ => null,
  };

  static PaymentStrings of(BuildContext context) =>
      forLocale(Localizations.localeOf(context));

  static PaymentStrings forLocale(Locale locale) =>
      locale.languageCode == 'ar' ? ar : en;

  static const ar = PaymentStrings._(
    howToPay: 'طريقة الدفع',
    card: 'بطاقة',
    cardNote: 'تدفع الآن في صفحة دفع آمنة',
    notNow: 'الدفع الإلكتروني غير متاح لهذا الطلب الآن.',
    orderAndPay: 'اطلب وادفع',
    title: 'أكمل الدفع',
    explain: 'يصل طلبك إلى المتجر بعد تأكيد الدفع.',
    payBeforeTpl: 'ادفع قبل {time}، وإلا يُلغى الطلب.',
    payNow: 'ادفع الآن',
    failed: 'لم تتم عملية الدفع. يمكنك المحاولة مرة أخرى.',
    confirming: 'نتأكد من حالة الدفع. قد يستغرق ذلك دقيقة.',
    exhausted: 'لا يمكن محاولة الدفع مرة أخرى لهذا الطلب.',
    windowClosed: 'انتهى وقت الدفع لهذا الطلب.',
    notOpen: 'هذا الطلب لم يعد ينتظر الدفع.',
    startRefused: 'تعذّر بدء الدفع. حاول مرة أخرى.',
    cannotOpen: 'تعذّر فتح صفحة الدفع. حاول مرة أخرى.',
    paidOnline: 'الدفع بالبطاقة',
    paidByCard: 'تم الدفع بالبطاقة',
  );

  static const en = PaymentStrings._(
    howToPay: 'How to pay',
    card: 'Card',
    cardNote: 'You pay now on a secure payment page',
    notNow: 'Online payment is not available for this order now.',
    orderAndPay: 'Order and pay',
    title: 'Complete the payment',
    explain: 'The store gets your order once the payment is confirmed.',
    payBeforeTpl: 'Pay before {time}, or the order is cancelled.',
    payNow: 'Pay now',
    failed: 'The payment did not go through. You can try again.',
    confirming: 'We are checking your payment. This can take a minute.',
    exhausted: 'Payment cannot be tried again for this order.',
    windowClosed: 'The time to pay for this order has passed.',
    notOpen: 'This order is no longer waiting for payment.',
    startRefused: 'The payment could not be started. Try again.',
    cannotOpen: 'The payment page could not be opened. Try again.',
    paidOnline: 'Card payment',
    paidByCard: 'Paid by card',
  );
}
