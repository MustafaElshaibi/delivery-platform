import 'package:material_ui/material_ui.dart';

/// Text of the offer and delivery screens (T-MOBILE-006), Arabic first. Reached through
/// `AppStrings.of(context).job`.
class JobStrings {
  const JobStrings._(this._v);

  factory JobStrings.forLocale(Locale locale) =>
      JobStrings._(locale.languageCode == 'en' ? _en : _ar);

  final Map<_J, String> _v;
  String _t(_J k) => _v[k]!;

  String get waitingForOffers => _t(_J.waitingForOffers);
  String get newOffer => _t(_J.newOffer);
  String get accept => _t(_J.accept);
  String get decline => _t(_J.decline);
  String get toStore => _t(_J.toStore);
  String get trip => _t(_J.trip);
  String get straightLine => _t(_J.straightLine);
  String get cashToCollect => _t(_J.cashToCollect);
  String get offerGone => _t(_J.offerGone);
  String secondsLeft(int s) => _t(_J.secondsLeftTpl).replaceAll('{s}', '$s');
  String km(String value) => _t(_J.kmTpl).replaceAll('{km}', value);

  String get statusAssigned => _t(_J.statusAssigned);
  String get statusAtStore => _t(_J.statusAtStore);
  String get statusPickedUp => _t(_J.statusPickedUp);
  String get statusEnRoute => _t(_J.statusEnRoute);
  String get pickupFrom => _t(_J.pickupFrom);
  String get deliverTo => _t(_J.deliverTo);
  String get items => _t(_J.items);
  String get callOnArrival => _t(_J.callOnArrival);
  String get doNotRing => _t(_J.doNotRing);
  String get notesForCourier => _t(_J.notesForCourier);
  String get call => _t(_J.call);
  String get navigate => _t(_J.navigate);
  String get cannotOpen => _t(_J.cannotOpen);
  String get arrived => _t(_J.arrived);
  String get pickedUp => _t(_J.pickedUp);
  String get departed => _t(_J.departed);
  String get delivered => _t(_J.delivered);
  String get waitingForReady => _t(_J.waitingForReady);
  String get giveBack => _t(_J.giveBack);
  String get reportProblem => _t(_J.reportProblem);
  String get refresh => _t(_J.refresh);
  String get deliveryChanged => _t(_J.deliveryChanged);
  String get deliveryDone => _t(_J.deliveryDone);
  String get failureReported => _t(_J.failureReported);
  String get released => _t(_J.released);
  String get customerNoName => _t(_J.customerNoName);

  /// An order the customer chose a time for (T-ORDER-011).
  String get scheduledFor => _t(_J.scheduledFor);
  String get scheduledHint => _t(_J.scheduledHint);

  String expectedBy(String time) =>
      _t(_J.expectedByTpl).replaceAll('{time}', time);
  String lateSince(String time) =>
      _t(_J.lateSinceTpl).replaceAll('{time}', time);

  String get cashTitle => _t(_J.cashTitle);

  /// An order the customer paid by card (T-PAYMENT-010).
  String get paidOnline => _t(_J.paidOnline);
  String get nothingToCollect => _t(_J.nothingToCollect);
  String get amountDue => _t(_J.amountDue);
  String get cashKept => _t(_J.cashKept);
  String get cashKeptHelp => _t(_J.cashKeptHelp);
  String get amountInvalid => _t(_J.amountInvalid);
  String get amountDiffers => _t(_J.amountDiffers);
  String get pinTitle => _t(_J.pinTitle);
  String get pinHelp => _t(_J.pinHelp);
  String get pinInvalid => _t(_J.pinInvalid);
  String get pinBySupport => _t(_J.pinBySupport);
  String get pinLockedHelp => _t(_J.pinLockedHelp);
  String pinAttemptsLeft(int n) =>
      _t(_J.pinAttemptsLeftTpl).replaceAll('{n}', '$n');
  String get customerDisputes => _t(_J.customerDisputes);
  String get confirmDelivered => _t(_J.confirmDelivered);
  String get disputeTitle => _t(_J.disputeTitle);
  String get recordDispute => _t(_J.recordDispute);
  String disputeBody(String amount) =>
      _t(_J.disputeBodyTpl).replaceAll('{amount}', amount);

  String get problemTitle => _t(_J.problemTitle);
  String get problemIntro => _t(_J.problemIntro);
  String get contactAttempts => _t(_J.contactAttempts);
  String get note => _t(_J.note);
  String get sendReport => _t(_J.sendReport);
  String get chooseCause => _t(_J.chooseCause);

  String get giveBackTitle => _t(_J.giveBackTitle);
  String get giveBackIntro => _t(_J.giveBackIntro);
  String get reason => _t(_J.reason);
  String get cancel => _t(_J.cancel);

  String get useDevLocation => _t(_J.useDevLocation);
  String get onDutyTitle => _t(_J.onDutyTitle);
  String get onDutyText => _t(_J.onDutyText);
  String get onDutyChannel => _t(_J.onDutyChannel);

  String get routeMapLabel => _t(_J.routeMapLabel);

  // The route screen (ADR-0053).
  String get openRoute => _t(_J.openRoute);
  String get routeTitle => _t(_J.routeTitle);
  String get routeToStore => _t(_J.routeToStore);
  String get routeToCustomer => _t(_J.routeToCustomer);
  String get routeWaiting => _t(_J.routeWaiting);
  String get routeNone => _t(_J.routeNone);
  String get routeRerouting => _t(_J.routeRerouting);
  String get routeFollow => _t(_J.routeFollow);
  String get routeOverview => _t(_J.routeOverview);
  String get routeExternal => _t(_J.routeExternal);
  String get routeEstimate => _t(_J.routeEstimate);
  String get turnRight => _t(_J.turnRight);
  String get turnLeft => _t(_J.turnLeft);
  String get turnSlightRight => _t(_J.turnSlightRight);
  String get turnSlightLeft => _t(_J.turnSlightLeft);
  String get turnSharpRight => _t(_J.turnSharpRight);
  String get turnSharpLeft => _t(_J.turnSharpLeft);
  String get turnUturn => _t(_J.turnUturn);
  String get turnStraight => _t(_J.turnStraight);
  String get turnRoundabout => _t(_J.turnRoundabout);
  String get turnRoundaboutExit => _t(_J.turnRoundaboutExit);
  String get turnArrive => _t(_J.turnArrive);
  String get turnDepart => _t(_J.turnDepart);

  /// Time by the road estimate, never "0 min".
  String minutes(Duration left) => _t(_J.minutesTpl).replaceAll(
    '{n}',
    '${left.inSeconds <= 60 ? 1 : (left.inSeconds / 60).ceil()}',
  );

  /// A road distance as a rider reads it: 10 m steps, then tenths of a kilometre.
  String distance(double meters) => meters < 950
      ? _t(_J.metersTpl).replaceAll('{n}', '${(meters / 10).round() * 10}')
      : km((meters / 1000).toStringAsFixed(1));
  String inDistance(double meters) =>
      _t(_J.inDistanceTpl).replaceAll('{d}', distance(meters));

  /// What to do at a step of the route, from OSRM's words for it.
  String turn(String maneuver, String? modifier, String? street) {
    final what = _t(switch (maneuver) {
      'arrive' => _J.turnArrive,
      'depart' => _J.turnDepart,
      'roundabout' || 'rotary' || 'roundabout turn' => _J.turnRoundabout,
      'exit roundabout' || 'exit rotary' => _J.turnRoundaboutExit,
      _ => switch (modifier) {
        'right' => _J.turnRight,
        'left' => _J.turnLeft,
        'slight right' => _J.turnSlightRight,
        'slight left' => _J.turnSlightLeft,
        'sharp right' => _J.turnSharpRight,
        'sharp left' => _J.turnSharpLeft,
        'uturn' => _J.turnUturn,
        _ => _J.turnStraight,
      },
    });
    if (street == null || street.isEmpty || maneuver == 'arrive') return what;
    return _t(_J.ontoTpl)
        .replaceAll('{turn}', what)
        .replaceAll('{street}', street);
  }

  /// What the customer sees (T-MOBILE-004); wording awaits the owner (D-062).
  String get customerSeesPosition => _t(_J.customerSeesPosition);
  String get notificationsOff => _t(_J.notificationsOff);
  String get offerAlertTitle => _t(_J.newOffer);

  /// The alert of an offer known only from its push: nothing about the order.
  String get offerPushBody => _t(_J.offerPushBody);
  String offerAlertPaid(String store) =>
      _t(_J.offerAlertPaidTpl).replaceAll('{store}', store);
  String offerAlertBody(String store, String cash) =>
      _t(_J.offerAlertBodyTpl)
          .replaceAll('{store}', store)
          .replaceAll('{cash}', cash);
  String get devLocationOn => _t(_J.devLocationOn);

  // Pay (T-DELIVERY-010, D-011).
  String get yourPay => _t(_J.yourPay);
  String get earningsTitle => _t(_J.earningsTitle);
  String get earnedToday => _t(_J.earnedToday);
  String get fewer => _t(_J.fewer);
  String get more => _t(_J.more);
  String get today => _t(_J.today);
  String get last7Days => _t(_J.last7Days);
  String get earningsTotal => _t(_J.earningsTotal);
  String get earningsNone => _t(_J.earningsNone);
  String get earningsNote => _t(_J.earningsNote);
  String get payNotSet => _t(_J.payNotSet);

  // Extra pay shown with an offer (T-DELIVERY-012).
  String get extrasTitle => _t(_J.extrasTitle);
  String extraWaiting(String amount, int grace) =>
      _t(_J.extraWaitingTpl)
          .replaceAll('{amount}', amount)
          .replaceAll('{grace}', '$grace');
  String extraCap(String amount) =>
      _t(_J.extraCapTpl).replaceAll('{amount}', amount);
  String extraFailed(String amount) =>
      _t(_J.extraFailedTpl).replaceAll('{amount}', amount);
  String extraReturn(String amount) =>
      _t(_J.extraReturnTpl).replaceAll('{amount}', amount);

  /// "n deliveries" with Arabic number agreement (1, 2, 3–10, 11+; 0 as none).
  String deliveries(int n) {
    if (_v == _en) return n == 1 ? '1 delivery' : '$n deliveries';
    if (n == 0) return 'لا توصيلات';
    if (n == 1) return 'توصيلة واحدة';
    if (n == 2) return 'توصيلتان';
    final mod = n % 100;
    if (mod >= 3 && mod <= 10) return '$n توصيلات';
    return '$n توصيلة';
  }

  String cause(String code) => switch (code) {
    'CUSTOMER_UNREACHABLE' => _t(_J.causeUnreachable),
    'INCORRECT_ADDRESS' => _t(_J.causeAddress),
    'CUSTOMER_REFUSED' => _t(_J.causeRefused),
    'COURIER_PROBLEM' => _t(_J.causeCourier),
    'MERCHANT_ERROR' => _t(_J.causeMerchant),
    'GOODS_DAMAGED_OR_MISSING' => _t(_J.causeGoods),
    'PLATFORM_FAILURE' => _t(_J.causePlatform),
    'SAFETY_INCIDENT' => _t(_J.causeSafety),
    _ => code,
  };

  /// Messages for the delivery error codes, or null when the code is not a delivery one.
  String? forCode(String code) => switch (code) {
    'OFFER_NOT_AVAILABLE' => _t(_J.offerGone),
    'DELIVERY_STATE_CONFLICT' ||
    'ASSIGNMENT_NOT_CURRENT' ||
    'DELIVERY_NOT_FOUND' => _t(_J.deliveryChanged),
    'ORDER_NOT_READY' => _t(_J.errNotReady),
    'RELEASE_NOT_ALLOWED' => _t(_J.errReleaseNotAllowed),
    'CONTACT_ATTEMPTS_REQUIRED' => _t(_J.errContactAttempts),
    'WAIT_REQUIRED' => _t(_J.errWaitRequired),
    'COURIER_NOT_ELIGIBLE' => _t(_J.errNotEligible),
    'DELIVERY_ALREADY_ASSIGNED' => _t(_J.offerGone),
    'PIN_REQUIRED' => _t(_J.errPinRequired),
    'PIN_INCORRECT' => _t(_J.errPinIncorrect),
    'PIN_EXPIRED' => _t(_J.errPinExpired),
    'PIN_NOT_ISSUED' => _t(_J.errPinNotIssued),
    'PIN_LOCKED' => _t(_J.pinLockedHelp),
    _ => null,
  };
}

enum _J {
  pinTitle,
  pinHelp,
  pinInvalid,
  pinBySupport,
  pinLockedHelp,
  pinAttemptsLeftTpl,
  errPinRequired,
  errPinIncorrect,
  errPinExpired,
  errPinNotIssued,
  waitingForOffers,
  newOffer,
  accept,
  decline,
  toStore,
  trip,
  straightLine,
  cashToCollect,
  offerGone,
  secondsLeftTpl,
  kmTpl,
  statusAssigned,
  statusAtStore,
  statusPickedUp,
  statusEnRoute,
  pickupFrom,
  deliverTo,
  items,
  callOnArrival,
  doNotRing,
  notesForCourier,
  call,
  navigate,
  cannotOpen,
  arrived,
  pickedUp,
  departed,
  delivered,
  waitingForReady,
  giveBack,
  reportProblem,
  refresh,
  deliveryChanged,
  deliveryDone,
  failureReported,
  released,
  customerNoName,
  scheduledFor,
  scheduledHint,
  expectedByTpl,
  lateSinceTpl,
  cashTitle,
  paidOnline,
  nothingToCollect,
  amountDue,
  cashKept,
  cashKeptHelp,
  amountInvalid,
  amountDiffers,
  customerDisputes,
  confirmDelivered,
  disputeTitle,
  recordDispute,
  disputeBodyTpl,
  problemTitle,
  problemIntro,
  contactAttempts,
  note,
  sendReport,
  chooseCause,
  giveBackTitle,
  giveBackIntro,
  reason,
  cancel,
  useDevLocation,
  onDutyTitle,
  onDutyText,
  onDutyChannel,
  routeMapLabel,
  openRoute,
  routeTitle,
  routeToStore,
  routeToCustomer,
  routeWaiting,
  routeNone,
  routeRerouting,
  routeFollow,
  routeOverview,
  routeExternal,
  routeEstimate,
  minutesTpl,
  metersTpl,
  inDistanceTpl,
  ontoTpl,
  turnRight,
  turnLeft,
  turnSlightRight,
  turnSlightLeft,
  turnSharpRight,
  turnSharpLeft,
  turnUturn,
  turnStraight,
  turnRoundabout,
  turnRoundaboutExit,
  turnArrive,
  turnDepart,
  customerSeesPosition,
  notificationsOff,
  offerAlertBodyTpl,
  offerAlertPaidTpl,
  offerPushBody,
  devLocationOn,
  causeUnreachable,
  causeAddress,
  causeRefused,
  causeCourier,
  causeMerchant,
  causeGoods,
  causePlatform,
  causeSafety,
  errNotReady,
  errReleaseNotAllowed,
  errContactAttempts,
  errWaitRequired,
  errNotEligible,
  yourPay,
  earningsTitle,
  earnedToday,
  fewer,
  more,
  today,
  last7Days,
  earningsTotal,
  earningsNone,
  earningsNote,
  payNotSet,
  extrasTitle,
  extraWaitingTpl,
  extraCapTpl,
  extraFailedTpl,
  extraReturnTpl,
}

const _ar = <_J, String>{
  _J.pinTitle: 'رمز التسليم',
  _J.pinHelp: 'اطلب من العميل الرمز المكوّن من 6 أرقام الظاهر في تطبيقه.',
  _J.pinInvalid: 'أدخل 6 أرقام',
  _J.pinBySupport: 'أكّد الدعم التسليم، فلا حاجة إلى رمز.',
  _J.pinLockedHelp: 'أُدخل رمز خاطئ مرات كثيرة. اتصل بالدعم ليؤكد التسليم.',
  _J.pinAttemptsLeftTpl: 'المحاولات المتبقية: {n}',
  _J.errPinRequired: 'أدخل رمز التسليم من العميل.',
  _J.errPinIncorrect: 'الرمز غير صحيح. تأكد منه مع العميل.',
  _J.errPinExpired: 'انتهت صلاحية الرمز. اطلب من العميل عرض رمز جديد.',
  _J.errPinNotIssued: 'لم يفتح العميل رمزه بعد. اطلب منه فتح الطلب في التطبيق.',
  _J.yourPay: 'أجرك',
  _J.earningsTitle: 'أرباحي',
  _J.earnedToday: 'أرباح اليوم',
  _J.fewer: 'أقل',
  _J.more: 'أكثر',
  _J.today: 'اليوم',
  _J.last7Days: 'آخر 7 أيام',
  _J.earningsTotal: 'المجموع',
  _J.earningsNone: 'لا توجد توصيلات مكتملة في هذه الفترة.',
  _J.earningsNote: 'يُحتسب الأجر للطلبات التي سُلّمت للعميل فقط.',
  _J.payNotSet: 'غير محدد',
  _J.extrasTitle: 'أجر إضافي قد ينطبق',
  _J.extraWaitingTpl: 'الانتظار عند الفرع: {amount} للدقيقة بعد {grace} دقيقة',
  _J.extraCapTpl: 'بحد أقصى {amount}',
  _J.extraFailedTpl: 'تعذر التسليم دون خطأ منك: {amount}',
  _J.extraReturnTpl: 'رحلة الإرجاع إلى الفرع: {amount}',
  _J.waitingForOffers: 'بانتظار طلبات التوصيل القريبة منك…',
  _J.newOffer: 'طلب توصيل جديد',
  _J.accept: 'قبول',
  _J.decline: 'رفض',
  _J.toStore: 'إلى المتجر',
  _J.trip: 'المشوار',
  _J.straightLine: 'مسافة تقريبية بخط مستقيم، وليست مسافة الطريق',
  _J.cashToCollect: 'النقد المطلوب تحصيله',
  _J.offerGone: 'لم يعد هذا الطلب متاحًا.',
  _J.secondsLeftTpl: 'متبقٍ {s} ث',
  _J.kmTpl: '{km} كم',
  _J.statusAssigned: 'توجّه إلى المتجر',
  _J.statusAtStore: 'في المتجر',
  _J.statusPickedUp: 'تم الاستلام',
  _J.statusEnRoute: 'في الطريق إلى العميل',
  _J.pickupFrom: 'الاستلام من',
  _J.deliverTo: 'التوصيل إلى',
  _J.items: 'الأصناف',
  _J.callOnArrival: 'اتصل بالعميل عند الوصول',
  _J.doNotRing: 'لا تقرع الجرس',
  _J.notesForCourier: 'ملاحظات للمندوب',
  _J.call: 'اتصال',
  _J.navigate: 'الخريطة',
  _J.cannotOpen: 'تعذّر فتح التطبيق على هذا الجهاز.',
  _J.arrived: 'وصلت إلى المتجر',
  _J.pickedUp: 'استلمت الطلب',
  _J.departed: 'انطلقت إلى العميل',
  _J.delivered: 'تم التسليم…',
  _J.waitingForReady: 'بانتظار أن يجهّز المتجر الطلب. اسحب للتحديث.',
  _J.giveBack: 'التخلي عن التوصيل',
  _J.reportProblem: 'الإبلاغ عن مشكلة',
  _J.refresh: 'تحديث',
  _J.deliveryChanged: 'تغيّرت حالة التوصيل. نعرض لك الحالة الحالية.',
  _J.deliveryDone: 'تم التسليم. أحسنت!',
  _J.failureReported:
      'تم الإبلاغ عن المشكلة. احتفظ بالطلب حتى يتواصل معك الدعم.',
  _J.released: 'تخليت عن التوصيل وسيُعرض على مندوب آخر.',
  _J.customerNoName: 'العميل',
  _J.scheduledFor: 'طلب مجدول، وقت التوصيل:',
  _J.scheduledHint: 'لا داعي للوصول قبل الموعد بساعات. بتوقيت مدينة المتجر.',
  _J.expectedByTpl: 'العميل يتوقعه قبل {time}',
  _J.lateSinceTpl: 'متأخر: كان متوقعاً قبل {time}',
  _J.cashTitle: 'تحصيل النقد',
  _J.paidOnline: 'مدفوع إلكترونيًا',
  _J.nothingToCollect: 'لا تأخذ نقدًا من العميل',
  _J.amountDue: 'المبلغ المستحق',
  _J.cashKept: 'المبلغ المحصّل',
  _J.cashKeptHelp: 'ما احتفظت به بعد إعادة الباقي للعميل',
  _J.amountInvalid: 'أدخل مبلغًا صحيحًا',
  _J.amountDiffers: 'يختلف عن المبلغ المستحق؛ سيتم تسجيل فرق.',
  _J.customerDisputes: 'العميل يعترض على المبلغ…',
  _J.disputeTitle: 'تسجيل اعتراض العميل؟',
  _J.disputeBodyTpl: 'سيُسجَّل التسليم مع المبلغ {amount} وتُفتح حالة يراجعها الدعم. استخدمه فقط إذا اعترض العميل فعلًا.',
  _J.recordDispute: 'تسجيل الاعتراض',
  _J.confirmDelivered: 'تأكيد التسليم',
  _J.problemTitle: 'الإبلاغ عن مشكلة في التوصيل',
  _J.problemIntro: 'ستبقى مسؤولًا عن الطلب حتى يحلّ الدعم المشكلة.',
  _J.contactAttempts: 'محاولات الاتصال بالعميل',
  _J.note: 'ملاحظة',
  _J.sendReport: 'إرسال البلاغ',
  _J.chooseCause: 'اختر سبب المشكلة',
  _J.giveBackTitle: 'التخلي عن التوصيل',
  _J.giveBackIntro: 'سيُعرض التوصيل على مندوب آخر.',
  _J.reason: 'السبب',
  _J.cancel: 'إلغاء',
  _J.useDevLocation: 'موقع تطويري (عدن، كريتر)',
  _J.onDutyTitle: 'أنت متصل لاستقبال الطلبات',
  _J.onDutyText: 'تتم مشاركة موقعك لتصلك طلبات التوصيل القريبة.',
  _J.onDutyChannel: 'أثناء العمل',
  _J.openRoute: 'اعرض الطريق',
  _J.routeTitle: 'الطريق إلى الوجهة',
  _J.routeToStore: 'إلى المتجر',
  _J.routeToCustomer: 'إلى العميل',
  _J.routeWaiting: 'بانتظار موقعك…',
  _J.routeNone: 'لا طريق متاح الآن. الخط المتقطع مستقيم وليس طريقًا؛ افتح تطبيق الخرائط للإرشاد.',
  _J.routeRerouting: 'خرجت عن الطريق. نبحث عن طريق جديد…',
  _J.routeFollow: 'تتبّع موقعي',
  _J.routeOverview: 'اعرض الطريق كاملًا',
  _J.routeExternal: 'افتح تطبيق الخرائط',
  _J.routeEstimate: 'تقدير دون حركة المرور',
  _J.minutesTpl: 'نحو {n} دقيقة',
  _J.metersTpl: '{n} م',
  _J.inDistanceTpl: 'بعد {d}',
  _J.ontoTpl: '{turn} إلى {street}',
  _J.turnRight: 'انعطف يمينًا',
  _J.turnLeft: 'انعطف يسارًا',
  _J.turnSlightRight: 'اتجه قليلًا إلى اليمين',
  _J.turnSlightLeft: 'اتجه قليلًا إلى اليسار',
  _J.turnSharpRight: 'انعطف يمينًا بشدة',
  _J.turnSharpLeft: 'انعطف يسارًا بشدة',
  _J.turnUturn: 'استدر للخلف',
  _J.turnStraight: 'تابع إلى الأمام',
  _J.turnRoundabout: 'ادخل الدوّار',
  _J.turnRoundaboutExit: 'اخرج من الدوّار',
  _J.turnArrive: 'وصلت إلى الوجهة',
  _J.turnDepart: 'ابدأ السير',
  _J.routeMapLabel: 'خريطة موقع المتجر وموقع العميل',
  _J.customerSeesPosition: 'يرى العميل موقعك أثناء توصيل الطلب إليه. وقد يرى اسمك الأول ورقمك إلى أن ينتهي الطلب.',
  _J.notificationsOff: 'الإشعارات متوقفة: لن تسمع الطلبات الجديدة والتطبيق في الخلفية. فعّلها من إعدادات الجهاز.',
  _J.offerAlertBodyTpl: '{store} · تحصيل {cash}. افتح التطبيق للقبول.',
  _J.offerAlertPaidTpl: '{store} · مدفوع إلكترونيًا. افتح التطبيق للقبول.',
  _J.offerPushBody: 'افتح التطبيق للرد على العرض.',
  _J.devLocationOn: 'يُستخدم موقع تطويري ثابت (نسخة التطوير فقط)',
  _J.causeUnreachable: 'تعذّر الوصول إلى العميل',
  _J.causeAddress: 'العنوان غير صحيح',
  _J.causeRefused: 'العميل رفض الاستلام',
  _J.causeCourier: 'مشكلة لدى المندوب',
  _J.causeMerchant: 'خطأ من المتجر',
  _J.causeGoods: 'الطلب تالف أو ناقص',
  _J.causePlatform: 'خلل في المنصة',
  _J.causeSafety: 'حادث أو خطر على السلامة',
  _J.errNotReady: 'لم يجهّز المتجر الطلب بعد.',
  _J.errReleaseNotAllowed:
      'بعد الاستلام لا يمكن التخلي عن التوصيل؛ أبلغ عن مشكلة.',
  _J.errContactAttempts: 'حاول الاتصال بالعميل أكثر من مرة قبل الإبلاغ.',
  _J.errWaitRequired: 'انتظر العميل مدة أطول قبل الإبلاغ.',
  _J.errNotEligible: 'لا يمكنك قبول طلبات الآن.',
};

const _en = <_J, String>{
  _J.pinTitle: 'Delivery code',
  _J.pinHelp: 'Ask the customer for the 6-digit code shown in their app.',
  _J.pinInvalid: 'Enter 6 digits',
  _J.pinBySupport: 'Support confirmed the handover; no code needed.',
  _J.pinLockedHelp:
      'Too many wrong codes. Call support to confirm the handover.',
  _J.pinAttemptsLeftTpl: '{n} attempts left',
  _J.errPinRequired: "Enter the customer's delivery code.",
  _J.errPinIncorrect: 'The code is not correct. Check it with the customer.',
  _J.errPinExpired: 'The code has expired. Ask the customer to show a new one.',
  _J.errPinNotIssued: 'The customer has not opened their code yet. Ask them to open the order in the app.',
  _J.yourPay: 'Your pay',
  _J.earningsTitle: 'My earnings',
  _J.earnedToday: 'Earned today',
  _J.fewer: 'Fewer',
  _J.more: 'More',
  _J.today: 'Today',
  _J.last7Days: 'Last 7 days',
  _J.earningsTotal: 'Total',
  _J.earningsNone: 'No completed deliveries in this period.',
  _J.earningsNote: 'Pay counts only for orders handed to the customer.',
  _J.payNotSet: 'Not set',
  _J.extrasTitle: 'Extra pay that could apply',
  _J.extraWaitingTpl:
      'Waiting at the branch: {amount} per minute after {grace} min',
  _J.extraCapTpl: 'at most {amount}',
  _J.extraFailedTpl: 'Failed delivery that is not your fault: {amount}',
  _J.extraReturnTpl: 'Return trip to the branch: {amount}',
  _J.waitingForOffers: 'Waiting for delivery offers near you…',
  _J.newOffer: 'New delivery offer',
  _J.accept: 'Accept',
  _J.decline: 'Decline',
  _J.toStore: 'To the store',
  _J.trip: 'Trip',
  _J.straightLine: 'Straight-line estimate, not road distance',
  _J.cashToCollect: 'Cash to collect',
  _J.offerGone: 'This offer is no longer available.',
  _J.secondsLeftTpl: '{s} s left',
  _J.kmTpl: '{km} km',
  _J.statusAssigned: 'Go to the store',
  _J.statusAtStore: 'At the store',
  _J.statusPickedUp: 'Picked up',
  _J.statusEnRoute: 'On the way to the customer',
  _J.pickupFrom: 'Pick up from',
  _J.deliverTo: 'Deliver to',
  _J.items: 'Items',
  _J.callOnArrival: 'Call the customer on arrival',
  _J.doNotRing: "Don't ring the bell",
  _J.notesForCourier: 'Notes for the courier',
  _J.call: 'Call',
  _J.navigate: 'Map',
  _J.cannotOpen: 'No app on this device can open it.',
  _J.arrived: "I've arrived at the store",
  _J.pickedUp: 'I have the order',
  _J.departed: "I'm on my way",
  _J.delivered: 'Delivered…',
  _J.waitingForReady:
      'Waiting for the store to mark the order ready. Pull to refresh.',
  _J.giveBack: 'Give the delivery back',
  _J.reportProblem: 'Report a problem',
  _J.refresh: 'Refresh',
  _J.deliveryChanged: 'The delivery changed. Showing where it stands now.',
  _J.deliveryDone: 'Delivered. Well done!',
  _J.failureReported:
      'Problem reported. Keep the order until support contacts you.',
  _J.released:
      'You gave the delivery back; another courier will be offered it.',
  _J.customerNoName: 'Customer',
  _J.scheduledFor: 'Scheduled order. Deliver:',
  _J.scheduledHint: "Do not arrive hours early. Store city's time.",
  _J.expectedByTpl: 'Customer expects it by {time}',
  _J.lateSinceTpl: 'Late: expected by {time}',
  _J.cashTitle: 'Cash collection',
  _J.paidOnline: 'Paid online',
  _J.nothingToCollect: 'Take no cash from the customer',
  _J.amountDue: 'Amount due',
  _J.cashKept: 'Cash collected',
  _J.cashKeptHelp: 'What you kept after giving the customer change',
  _J.amountInvalid: 'Enter a valid amount',
  _J.amountDiffers:
      'This differs from the amount due; a discrepancy will be recorded.',
  _J.customerDisputes: 'The customer disputes the amount…',
  _J.disputeTitle: 'Record a dispute?',
  _J.disputeBodyTpl: 'The delivery is recorded with {amount} collected and support gets a case to review. Use this only if the customer actually disputes the amount.',
  _J.recordDispute: 'Record dispute',
  _J.confirmDelivered: 'Confirm delivery',
  _J.problemTitle: 'Report a delivery problem',
  _J.problemIntro:
      'You stay responsible for the order until support resolves it.',
  _J.contactAttempts: 'Attempts to reach the customer',
  _J.note: 'Note',
  _J.sendReport: 'Send report',
  _J.chooseCause: 'Choose what went wrong',
  _J.giveBackTitle: 'Give the delivery back',
  _J.giveBackIntro: 'The delivery will be offered to another courier.',
  _J.reason: 'Reason',
  _J.cancel: 'Cancel',
  _J.useDevLocation: 'Development location (Aden, Crater)',
  _J.onDutyTitle: 'You are on duty',
  _J.onDutyText: 'Sharing your location so nearby delivery offers reach you.',
  _J.onDutyChannel: 'On duty',
  _J.openRoute: 'Show the way',
  _J.routeTitle: 'The way there',
  _J.routeToStore: 'To the store',
  _J.routeToCustomer: 'To the customer',
  _J.routeWaiting: 'Waiting for your position…',
  _J.routeNone: 'No road route right now. The dashed line is straight, not a road; open your maps app for directions.',
  _J.routeRerouting: 'You left the route. Looking for a new one…',
  _J.routeFollow: 'Follow my position',
  _J.routeOverview: 'Show the whole way',
  _J.routeExternal: 'Open maps app',
  _J.routeEstimate: 'Estimate without traffic',
  _J.minutesTpl: 'About {n} min',
  _J.metersTpl: '{n} m',
  _J.inDistanceTpl: 'In {d}',
  _J.ontoTpl: '{turn} onto {street}',
  _J.turnRight: 'Turn right',
  _J.turnLeft: 'Turn left',
  _J.turnSlightRight: 'Keep right',
  _J.turnSlightLeft: 'Keep left',
  _J.turnSharpRight: 'Turn sharp right',
  _J.turnSharpLeft: 'Turn sharp left',
  _J.turnUturn: 'Make a U-turn',
  _J.turnStraight: 'Go straight',
  _J.turnRoundabout: 'Enter the roundabout',
  _J.turnRoundaboutExit: 'Leave the roundabout',
  _J.turnArrive: 'You are there',
  _J.turnDepart: 'Start',
  _J.routeMapLabel: 'Map of the store and the customer',
  _J.customerSeesPosition: 'The customer sees your position while the order is on the way to them. They may see your first name and number until the order ends.',
  _J.notificationsOff: 'Notifications are off: you will not hear new offers while the app is in the background. Turn them on in the device settings.',
  _J.offerAlertBodyTpl: '{store} · collect {cash}. Open the app to accept.',
  _J.offerAlertPaidTpl: '{store} · paid online. Open the app to accept.',
  _J.offerPushBody: 'Open the app to answer the offer.',
  _J.devLocationOn: 'Using a fixed development location (debug builds only)',
  _J.causeUnreachable: 'Customer unreachable',
  _J.causeAddress: 'Wrong address',
  _J.causeRefused: 'Customer refused the order',
  _J.causeCourier: 'A problem on my side',
  _J.causeMerchant: 'Store mistake',
  _J.causeGoods: 'Order damaged or missing items',
  _J.causePlatform: 'App or platform problem',
  _J.causeSafety: 'Accident or safety risk',
  _J.errNotReady: 'The store has not marked the order ready yet.',
  _J.errReleaseNotAllowed:
      'After pickup you cannot give the delivery back; report a problem.',
  _J.errContactAttempts:
      'Try to reach the customer more than once before reporting.',
  _J.errWaitRequired: 'Wait longer for the customer before reporting.',
  _J.errNotEligible: 'You cannot take offers right now.',
};
