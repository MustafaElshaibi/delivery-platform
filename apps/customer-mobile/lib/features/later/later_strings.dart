/// Texts of orders for a later time (T-ORDER-011), in both languages at once: the receipt can
/// be read in either, whatever language the app is in.
class LaterStrings {
  const LaterStrings._({
    required this.languageCode,
    required this.whenTitle,
    required this.now,
    required this.asSoonAsPossible,
    required this.later,
    required this.chooseDayTime,
    required this.changeTime,
    required this.chooseTitle,
    required this.cityTime,
    required this.noTimes,
    required this.closedNow,
    required this.closedChoose,
    required this.closedOrderWhenOpen,
    required this.closedTakesLater,
    required this.choiceGone,
    required this.orderNow,
    required this.deliveryTime,
    required this.chosenDeliveryTime,
    required this.forTimeTpl,
    required this.freeUntilTpl,
    required this.freeUntilAccepted,
    required this.afterThat,
    required this.scheduled,
    required this.scheduledForTpl,
    required this.answerByTpl,
    required this.cancelUntilTpl,
    required this.cancelEnded,
    required this.laterUnavailable,
    required this.windowUnavailable,
    required this.windowFull,
    required this.cashNotEligible,
    required this.laterLimit,
    required this.cashOnly,
    required this.deadlinePassed,
    required this.pickedUp,
    required this.scheduledAccepted,
    required this.mayBeLate,
  });

  final String languageCode;
  final String whenTitle;
  final String now;
  final String asSoonAsPossible;
  final String later;
  final String chooseDayTime;
  final String changeTime;
  final String chooseTitle;
  final String cityTime;
  final String noTimes;
  final String closedNow;
  final String closedChoose;
  final String closedOrderWhenOpen;
  final String closedTakesLater;
  final String choiceGone;
  final String orderNow;
  final String deliveryTime;
  final String chosenDeliveryTime;
  final String forTimeTpl;
  final String freeUntilTpl;
  final String freeUntilAccepted;
  final String afterThat;
  final String scheduled;
  final String scheduledForTpl;
  final String answerByTpl;
  final String cancelUntilTpl;
  final String cancelEnded;
  final String laterUnavailable;
  final String windowUnavailable;
  final String windowFull;
  final String cashNotEligible;
  final String laterLimit;
  final String cashOnly;
  final String deadlinePassed;
  final String pickedUp;

  /// The two notification types of a later order.
  final String scheduledAccepted;
  final String mayBeLate;

  String forTime(String window) => forTimeTpl.replaceAll('{window}', window);
  String freeUntil(String moment) =>
      freeUntilTpl.replaceAll('{moment}', moment);
  String scheduledFor(String window) =>
      scheduledForTpl.replaceAll('{window}', window);
  String answerBy(String moment) => answerByTpl.replaceAll('{moment}', moment);
  String cancelUntil(String moment) =>
      cancelUntilTpl.replaceAll('{moment}', moment);

  /// The message of a refusal that only an order for a later time can get.
  String? error(String code) => switch (code) {
    'LATER_ORDERS_UNAVAILABLE' => laterUnavailable,
    'DELIVERY_WINDOW_UNAVAILABLE' => windowUnavailable,
    'DELIVERY_WINDOW_FULL' => windowFull,
    'CASH_LATER_ORDER_NOT_ELIGIBLE' => cashNotEligible,
    'LATER_ORDER_LIMIT' => laterLimit,
    'CANCELLATION_DEADLINE_PASSED' => deadlinePassed,
    'DELIVERY_ALREADY_PICKED_UP' => pickedUp,
    _ => null,
  };

  static LaterStrings of(String languageCode) => languageCode == 'en' ? en : ar;

  static const ar = LaterStrings._(
    languageCode: 'ar',
    whenTitle: 'متى تريد طلبك؟',
    now: 'الآن',
    asSoonAsPossible: 'في أقرب وقت',
    later: 'في وقت لاحق',
    chooseDayTime: 'اختر اليوم والساعة',
    changeTime: 'تغيير الوقت',
    chooseTitle: 'اختر وقت التوصيل',
    cityTime: 'الأوقات بتوقيت مدينة المتجر.',
    noTimes: 'لا توجد أوقات متاحة الآن.',
    closedNow: 'المتجر لا يستقبل طلبات فورية الآن.',
    closedChoose: 'المتجر لا يستقبل طلبات فورية الآن. يمكنك الطلب لوقت لاحق.',
    closedOrderWhenOpen: 'يمكنك الطلب للآن عندما يفتح المتجر.',
    closedTakesLater:
        'المتجر لا يستقبل طلبات فورية الآن، لكن يمكنك الطلب لوقت لاحق: '
        'اختر الوقت عند إتمام الطلب.',
    choiceGone: 'الوقت الذي اخترته لم يعد متاحًا. اختر من جديد.',
    orderNow: 'اطلب للآن بدلًا من ذلك',
    deliveryTime: 'وقت التوصيل',
    chosenDeliveryTime: 'وقت التوصيل المختار',
    forTimeTpl: 'التوصيل: {window}',
    freeUntilTpl: 'يمكنك الإلغاء مجانًا إلى أن يقبل المتجر، ثم حتى {moment}.',
    freeUntilAccepted:
        'يمكنك الإلغاء مجانًا إلى أن يقبل المتجر. الوقت قريب، فلا يمكن '
        'الإلغاء من التطبيق بعد قبوله.',
    afterThat: 'بعد ذلك تواصل مع الدعم لإلغاء الطلب.',
    scheduled: 'مجدول',
    scheduledForTpl: 'مجدول: {window}',
    answerByTpl:
        'أمام المتجر حتى {moment} للرد. إذا لم يرد يُلغى الطلب ولا تدفع شيئًا.',
    cancelUntilTpl: 'يمكنك الإلغاء مجانًا حتى {moment}.',
    cancelEnded:
        'لا يمكن إلغاء هذا الطلب من التطبيق الآن. تواصل مع الدعم لإلغائه.',
    laterUnavailable: 'المتجر لا يستقبل طلبات لوقت لاحق الآن.',
    windowUnavailable: 'هذا الوقت لم يعد متاحًا. اختر وقتًا آخر.',
    windowFull: 'اكتملت الطلبات في هذا الوقت. اختر وقتًا آخر.',
    cashNotEligible:
        'الطلب نقدًا لوقت لاحق متاح بعد أول طلب يكتمل. اطلب للآن أولًا.',
    laterLimit:
        'لديك الحد الأقصى من الطلبات المفتوحة لوقت لاحق. انتظر حتى يصلك '
        'أحدها، أو اطلب للآن.',
    cashOnly:
        'الطلبات لوقت لاحق تُدفع نقدًا، والدفع النقدي غير متاح لهذا الطلب.',
    deadlinePassed:
        'انتهت مهلة الإلغاء من التطبيق. تواصل مع الدعم لإلغاء الطلب.',
    pickedUp: 'استلم المندوب طلبك، فلا يمكن إلغاؤه من هنا. تواصل مع الدعم.',
    scheduledAccepted: 'قبل المتجر طلبك لوقت لاحق. افتحه لترى الموعد.',
    mayBeLate: 'قد يتأخر طلبك المجدول، ونحن نعمل على ذلك.',
  );

  static const en = LaterStrings._(
    languageCode: 'en',
    whenTitle: 'When do you want it?',
    now: 'Now',
    asSoonAsPossible: 'As soon as possible',
    later: 'Later',
    chooseDayTime: 'Choose a day and time',
    changeTime: 'Change time',
    chooseTitle: 'Choose a delivery time',
    cityTime: "Times are in the store's city time.",
    noTimes: 'No times are free right now.',
    closedNow: 'The store is not taking orders for now.',
    closedChoose:
        'The store is not taking orders for now. You can order for later.',
    closedOrderWhenOpen: 'You can order for now when the store is open.',
    closedTakesLater:
        'The store is not taking orders for now, but you can order for '
        'later: choose the time at checkout.',
    choiceGone: 'The time you chose is no longer available. Choose again.',
    orderNow: 'Order for now instead',
    deliveryTime: 'Delivery time',
    chosenDeliveryTime: 'Chosen delivery time',
    forTimeTpl: 'Delivery: {window}',
    freeUntilTpl:
        'You can cancel free until the store accepts, and after that until '
        '{moment}.',
    freeUntilAccepted:
        'You can cancel free until the store accepts. This time is close, so '
        'you cannot cancel in the app after that.',
    afterThat: 'After that, contact support to cancel.',
    scheduled: 'Scheduled',
    scheduledForTpl: 'Scheduled for {window}',
    answerByTpl:
        'The store has until {moment} to answer. If it does not, the order is '
        'cancelled and you pay nothing.',
    cancelUntilTpl: 'You can cancel free until {moment}.',
    cancelEnded:
        'This order can no longer be cancelled in the app. Contact support to '
        'cancel it.',
    laterUnavailable: 'This store is not taking orders for later right now.',
    windowUnavailable: 'That time is no longer available. Choose another one.',
    windowFull: 'That time is full. Choose another one.',
    cashNotEligible:
        'Cash for a later time opens after your first completed order. Order '
        'for now first.',
    laterLimit:
        'You have as many open orders for later as allowed. Wait until one '
        'is delivered, or order for now.',
    cashOnly:
        'Orders for later are paid in cash, and cash is not available for '
        'this order.',
    deadlinePassed:
        'The time to cancel in the app has passed. Contact support to cancel.',
    pickedUp:
        'The courier already has your order, so it cannot be cancelled here. '
        'Contact support.',
    scheduledAccepted:
        'The store accepted your order for later. Open it to see the time.',
    mayBeLate: 'Your scheduled order may be late. We are working on it.',
  );
}
