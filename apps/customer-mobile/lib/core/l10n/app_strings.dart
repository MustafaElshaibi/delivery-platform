import 'dart:math' show max;

import 'package:material_ui/material_ui.dart';

import '../../features/later/later_strings.dart';
import '../../features/orders/claim_strings.dart';
import '../location/location_source.dart';

/// User-facing text of the customer app. Arabic is the default language (NFR-13); English is
/// the second. Every string the app shows lives here, so a screen never hard-codes text.
///
/// Hand-written instead of generated ARB files while the app has a few dozen strings; switch to
/// `flutter gen-l10n` when translators need files.
class AppStrings {
  const AppStrings._(this._values, this.locale);

  final Map<_K, String> _values;
  final Locale locale;

  static const supportedLocales = [Locale('ar'), Locale('en')];
  static const delegate = _AppStringsDelegate();

  static AppStrings of(BuildContext context) =>
      Localizations.of<AppStrings>(context, AppStrings) ??
      forLocale(const Locale('ar'));

  static AppStrings forLocale(Locale locale) => locale.languageCode == 'en'
      ? const AppStrings._(_en, Locale('en'))
      : const AppStrings._(_ar, Locale('ar'));

  String _t(_K key) => _values[key]!;

  LaterStrings get _later => LaterStrings.of(locale.languageCode);

  String get phone => _t(_K.phone);
  String get phoneHint => _t(_K.phoneHint);
  String get password => _t(_K.password);
  String get passwordRule => _t(_K.passwordRule);
  String get name => _t(_K.name);
  String get signIn => _t(_K.signIn);
  String get signInTitle => _t(_K.signInTitle);
  String get noAccount => _t(_K.noAccount);
  String get register => _t(_K.register);
  String get registerTitle => _t(_K.registerTitle);
  String get haveAccount => _t(_K.haveAccount);
  String get forgotPassword => _t(_K.forgotPassword);
  String get resetTitle => _t(_K.resetTitle);
  String get resetIntro => _t(_K.resetIntro);
  String get sendCode => _t(_K.sendCode);
  String get resendCode => _t(_K.resendCode);
  String get code => _t(_K.code);
  String get codeSent => _t(_K.codeSent);
  String get newPassword => _t(_K.newPassword);
  String get savePassword => _t(_K.savePassword);
  String get passwordChanged => _t(_K.passwordChanged);
  String get verifyTitle => _t(_K.verifyTitle);
  String get verifyIntro => _t(_K.verifyIntro);
  String get verifyNoCodeYet => _t(_K.verifyNoCodeYet);
  String get confirm => _t(_K.confirm);
  String get signOut => _t(_K.signOut);
  String get signOutConfirm => _t(_K.signOutConfirm);
  String get retry => _t(_K.retry);
  String get loadFailed => _t(_K.loadFailed);
  String get homeComingSoon => _t(_K.homeComingSoon);
  String get required => _t(_K.required);
  String get codeFormat => _t(_K.codeFormat);
  String get mfaNotSupported => _t(_K.mfaNotSupported);
  String welcome(String name) => _t(_K.welcome).replaceAll('{name}', name);

  // The redesign (T-DESIGN-002).
  String get navHome => _t(_K.navHome);
  String get navOrders => _t(_K.navOrders);
  String get navSearch => _t(_K.navSearch);
  String get searchMenu => _t(_K.searchMenu);
  String get clearSearch => _t(_K.clearSearch);
  String get noResultsTitle => _t(_K.noResultsTitle);
  String get noProductFound => _t(_K.noProductFound);
  String fromPrice(String amount) =>
      _t(_K.fromPriceTpl).replaceAll('{amount}', amount);
  String get increase => _t(_K.increase);
  String get decrease => _t(_K.decrease);
  String get orderItems => _t(_K.orderItems);
  String get orderSummary => _t(_K.orderSummary);
  String get stepSent => _t(_K.stepSent);
  String get stepPreparing => _t(_K.stepPreparing);
  String get stepOnTheWay => _t(_K.stepOnTheWay);
  String get stepDelivered => _t(_K.stepDelivered);

  String get later => _t(_K.later);
  String get verifyBanner => _t(_K.verifyBanner);
  String get verifyNow => _t(_K.verifyNow);

  String get deliverTo => _t(_K.deliverTo);
  String get changeAddress => _t(_K.changeAddress);
  String get noAddressTitle => _t(_K.noAddressTitle);
  String get noAddressBody => _t(_K.noAddressBody);
  String get addAddress => _t(_K.addAddress);
  String get notCovered => _t(_K.notCovered);
  String get noStores => _t(_K.noStores);
  String get chooseMarket => _t(_K.chooseMarket);
  String get openNowTitle => _t(_K.openNowTitle);
  String get fourStars => _t(_K.fourStars);
  String get storesTitle => _t(_K.storesTitle);
  String get noMatchingStores => _t(_K.noMatchingStores);
  String get clearFilters => _t(_K.clearFilters);
  String get nothingOpen => _t(_K.nothingOpen);
  String get activeOrder => _t(_K.activeOrder);
  String get loadingMore => _t(_K.loadingMore);
  String get searchHint => _t(_K.searchHint);
  String get searchPrompt => _t(_K.searchPrompt);
  String get recentSearches => _t(_K.recentSearches);
  String get clearRecentSearches => _t(_K.clearRecentSearches);
  String get noSearchResults => _t(_K.noSearchResults);
  String get moreMatches => _t(_K.moreMatches);

  /// When a closed branch opens next, as the server computed it in the branch's own calendar.
  String opensAt({
    required int inDays,
    required int dayOfWeek,
    required String time,
  }) =>
      _t(switch (inDays) {
            0 => _K.opensTodayTpl,
            1 => _K.opensTomorrowTpl,
            _ => _K.opensOnTpl,
          })
          .replaceAll('{day}', _t(_weekdays[dayOfWeek % 7]))
          .replaceAll(
            '{time}',
            // Kept left to right inside Arabic text.
            '\u2066$time\u2069',
          );

  static const _weekdays = [
    _K.sunday,
    _K.monday,
    _K.tuesday,
    _K.wednesday,
    _K.thursday,
    _K.friday,
    _K.saturday,
  ];
  String get storeOpen => _t(_K.storeOpen);
  String get storeBusy => _t(_K.storeBusy);
  String get storeClosedNow => _t(_K.storeClosedNow);
  String get storeTemporarilyClosed => _t(_K.storeTemporarilyClosed);
  String get storeUnavailableShort => _t(_K.storeUnavailableShort);
  String get myOrders => _t(_K.myOrders);
  String get notifications => _t(_K.notifications);
  String get markAllRead => _t(_K.markAllRead);
  String get noNotifications => _t(_K.noNotifications);

  String get yourCourier => _t(_K.yourCourier);

  /// The text of a notification type (ADR-0015); null for a type this version does not know,
  /// which the list then skips.
  String? notificationText(String type) => switch (type) {
    'ITEM_CLAIM_REPLACEMENT_OFFERED' => ClaimStrings.of(
      locale.languageCode,
    ).notifyOffered,
    'ITEM_CLAIM_DECIDED' => ClaimStrings.of(locale.languageCode).notifyDecided,
    'ORDER_ACCEPTED' => _t(_K.ntOrderAccepted),
    'ORDER_SCHEDULED_ACCEPTED' => _later.scheduledAccepted,
    'ORDER_MAY_BE_LATE' => _later.mayBeLate,
    'ORDER_REJECTED' => _t(_K.ntOrderRejected),
    'ORDER_EXPIRED' => _t(_K.ntOrderExpired),
    'ORDER_CANCELLED' => _t(_K.ntOrderCancelled),
    'ORDER_ON_THE_WAY' => _t(_K.ntOrderOnTheWay),
    'ORDER_DELIVERED' => _t(_K.ntOrderDelivered),
    'ORDER_NOT_DELIVERED' => _t(_K.ntOrderNotDelivered),
    'ORDER_REVISED' => _t(_K.ntOrderRevised),
    'ORDER_AMENDMENT_REQUESTED' => _t(_K.ntAmendmentRequested),
    'DELIVERY_COURIER_MESSAGE' => _t(_K.ntCourierMessage),
    'SUPPORT_TICKET_REPLIED' => _t(_K.ntSupportReplied),
    'SUPPORT_TICKET_RESOLVED' => _t(_K.ntSupportResolved),
    'COURIER_APPLICATION_APPROVED' => _t(_K.ntCourierApproved),
    'COURIER_APPLICATION_REJECTED' => _t(_K.ntCourierRejected),
    'COURIER_SUSPENDED' => _t(_K.ntCourierSuspended),
    'COURIER_REINSTATED' => _t(_K.ntCourierReinstated),
    'MERCHANT_APPLICATION_APPROVED' => _t(_K.ntStoreApproved),
    'MERCHANT_APPLICATION_REJECTED' => _t(_K.ntStoreRejected),
    'ACCOUNT_CONTACT_CHANGED' => _t(_K.ntContactChanged),
    'ACCOUNT_MFA_RESET' => _t(_K.ntMfaReset),
    'ACCOUNT_MFA_ENABLED' => _t(_K.ntMfaEnabled),
    'ACCOUNT_MFA_DISABLED' => _t(_K.ntMfaDisabled),
    'ACCOUNT_RECOVERY_CODES_REPLACED' => _t(_K.ntRecoveryCodes),
    _ => null,
  };
  String get addressesTitle => _t(_K.addressesTitle);
  String get defaultAddress => _t(_K.defaultAddress);
  String get newAddressTitle => _t(_K.newAddressTitle);
  String get addressLabel => _t(_K.addressLabel);
  String get addressDetails => _t(_K.addressDetails);
  String get optionalField => _t(_K.optionalField);

  /// The label of a typed address field, by its API name.
  String addressField(String name) => _t(switch (name) {
    'region' => _K.fieldRegion,
    'city' => _K.fieldCity,
    'district' => _K.fieldDistrict,
    'street' => _K.fieldStreet,
    'building' => _K.fieldBuilding,
    'floor' => _K.fieldFloor,
    'unit' => _K.fieldUnit,
    'postalCode' => _K.fieldPostalCode,
    _ => _K.fieldLandmark,
  });
  String get courierNotes => _t(_K.courierNotes);
  String locationProblem(LocationProblem problem) => switch (problem) {
    LocationProblem.servicesOff => locServicesOff,
    LocationProblem.denied => locDenied,
    LocationProblem.deniedForever => locDeniedForever,
    LocationProblem.unavailable => locUnavailable,
  };
  String get useMyLocation => _t(_K.useMyLocation);
  String get chooseOnMap => _t(_K.chooseOnMap);
  String get adjustOnMap => _t(_K.adjustOnMap);
  String get mapPickerTitle => _t(_K.mapPickerTitle);
  String get mapPickerLabel => _t(_K.mapPickerLabel);
  String get mapHint => _t(_K.mapHint);
  String get outsideDelivery => _t(_K.outsideDelivery);
  String get outsideMovePin => _t(_K.outsideMovePin);
  String get farAway => _t(_K.farAway);
  String get mapConfirm => _t(_K.mapConfirm);
  String get mapLoadFailed => _t(_K.mapLoadFailed);
  String get mapLocationOutside => _t(_K.mapLocationOutside);
  String get mapPointOutside => _t(_K.mapPointOutside);
  String get mapPreviewLabel => _t(_K.mapPreviewLabel);
  String get useDevLocation => _t(_K.useDevLocation);
  String get locationCaptured => _t(_K.locationCaptured);
  String get locationNeeded => _t(_K.locationNeeded);
  String get saveAddress => _t(_K.saveAddress);
  String get detailsRule => _t(_K.detailsRule);
  String get locServicesOff => _t(_K.locServicesOff);
  String get locDenied => _t(_K.locDenied);
  String get locDeniedForever => _t(_K.locDeniedForever);
  String get locUnavailable => _t(_K.locUnavailable);
  String get allCategories => _t(_K.allCategories);
  String get noProducts => _t(_K.noProducts);
  String get storeNotTakingOrders => _t(_K.storeNotTakingOrders);
  String get addToCart => _t(_K.addToCart);
  String get chooseOne => _t(_K.chooseOne);
  String get unavailable => _t(_K.unavailable);
  String get quantity => _t(_K.quantity);
  String get replaceCartTitle => _t(_K.replaceCartTitle);
  String get replaceCartBody => _t(_K.replaceCartBody);
  String get replaceCartConfirm => _t(_K.replaceCartConfirm);
  String get cartAddressTitle => _t(_K.cartAddressTitle);
  String get cartAddressBody => _t(_K.cartAddressBody);
  String get keepAddress => _t(_K.keepAddress);
  String get emptyCart => _t(_K.emptyCart);
  String get cancel => _t(_K.cancel);
  String get cancelOrder => _t(_K.cancelOrder);
  String get cancelOrderTitle => _t(_K.cancelOrderTitle);
  String get cancelOrderNoFee => _t(_K.cancelOrderNoFee);
  String get cancelOrderConfirm => _t(_K.cancelOrderConfirm);
  String get keepOrder => _t(_K.keepOrder);
  String get cancelAccepted => _t(_K.cancelAccepted);
  String get cancelChanged => _t(_K.cancelChanged);
  String get addedToCart => _t(_K.addedToCart);
  String get cartTitle => _t(_K.cartTitle);
  String get cartEmpty => _t(_K.cartEmpty);
  String get browseStores => _t(_K.browseStores);
  String get remove => _t(_K.remove);
  String get itemUnavailable => _t(_K.itemUnavailable);
  String get clearCart => _t(_K.clearCart);
  String get goToCheckout => _t(_K.goToCheckout);
  String get pricesAtCheckout => _t(_K.pricesAtCheckout);
  String get checkoutTitle => _t(_K.checkoutTitle);
  String get payCash => _t(_K.payCash);
  String get trackingTitle => _t(_K.trackingTitle);
  String get trackingNotStarted => _t(_K.trackingNotStarted);
  String get trackingUnavailable => _t(_K.trackingUnavailable);
  String get trackingLastKnown => _t(_K.trackingLastKnown);
  String get trackingOnTheWay => _t(_K.trackingOnTheWay);
  String get trackingMapLabel => _t(_K.trackingMapLabel);

  /// Always worded as a straight line: it is not a road distance (D-020).
  String trackingDistance(double meters) => meters < 950
      ? _t(_K.trackingMetersTpl)
            .replaceAll('{n}', '${(meters / 10).round() * 10}')
      : _t(_K.trackingKilometersTpl)
            .replaceAll('{n}', (meters / 1000).toStringAsFixed(1));

  /// When the courier should be here, by the road estimate.
  String trackingEta(Duration left) =>
      _t(_K.trackingEtaTpl)
          .replaceAll('{n}', '${max(1, (left.inSeconds / 60).ceil())}');

  /// What is left of the road, rounded to 50 m so that it does not look more exact than it is.
  String trackingRoad(double meters) => meters < 950
      ? _t(_K.trackingRoadMetersTpl)
            .replaceAll('{n}', '${max(1, (meters / 50).round()) * 50}')
      : _t(_K.trackingRoadKilometersTpl)
            .replaceAll('{n}', (meters / 1000).toStringAsFixed(1));
  String get mapZoomIn => _t(_K.mapZoomIn);
  String get mapZoomOut => _t(_K.mapZoomOut);
  String get mapSearch => _t(_K.mapSearch);
  String get mapSearchNone => _t(_K.mapSearchNone);
  String get mapSearchClear => _t(_K.mapSearchClear);
  String mapNear(String place) =>
      _t(_K.mapNearTpl).replaceAll('{place}', place);
  String trackingUpdated(Duration age) => age.inSeconds < 60
      ? _t(_K.trackingSecondsTpl).replaceAll('{n}', '${age.inSeconds}')
      : _t(_K.trackingMinutesTpl).replaceAll('{n}', '${age.inMinutes}');
  String get subtotal => _t(_K.subtotal);
  String get discount => _t(_K.discount);
  String get deliveryFee => _t(_K.deliveryFee);
  String get serviceFee => _t(_K.serviceFee);
  String get tax => _t(_K.tax);
  String get cashRounding => _t(_K.cashRounding);
  String get total => _t(_K.total);
  String get placeOrder => _t(_K.placeOrder);
  String get quoteChanged => _t(_K.quoteChanged);
  String get paysWithTitle => _t(_K.paysWithTitle);
  String get paysWithUnknown => _t(_K.paysWithUnknown);
  String get paysWithExact => _t(_K.paysWithExact);
  String get paysWithOther => _t(_K.paysWithOther);
  String get paysWithAmount => _t(_K.paysWithAmount);
  String get paysWithTooLow => _t(_K.paysWithTooLow);
  String get paysExactLine => _t(_K.paysExactLine);
  String paysWithLine(String amount) =>
      _t(_K.paysWithLineTpl).replaceAll('{amount}', amount);
  String get cashCardTitle => _t(_K.cashCardTitle);
  String cashQuestion(String amount) =>
      _t(_K.cashQuestionTpl).replaceAll('{amount}', amount);
  String cashExtraQuestion(String amount) =>
      _t(_K.cashExtraQuestionTpl).replaceAll('{amount}', amount);
  String get cashCorrect => _t(_K.cashCorrect);
  String get cashTip => _t(_K.cashTip);
  String get cashNotTip => _t(_K.cashNotTip);
  String get cashOtherAmount => _t(_K.cashOtherAmount);
  String get cashPaidField => _t(_K.cashPaidField);
  String cashPaidInvalid(String amount) =>
      _t(_K.cashPaidInvalidTpl).replaceAll('{amount}', amount);
  String get cashSend => _t(_K.cashSend);
  String get cashSaved => _t(_K.cashSaved);
  String cashSaidCorrect(String amount) =>
      _t(_K.cashSaidCorrect).replaceAll('{amount}', amount);
  String cashSaidTip(String amount) =>
      _t(_K.cashSaidTip).replaceAll('{amount}', amount);
  String cashSaidNotTip(String amount) =>
      _t(_K.cashSaidNotTip).replaceAll('{amount}', amount);
  String cashSaidWrong(String amount) =>
      _t(_K.cashSaidWrong).replaceAll('{amount}', amount);
  String get promoCode => _t(_K.promoCode);
  String get applyCode => _t(_K.applyCode);
  String get removeCode => _t(_K.removeCode);
  String storeOffers(String names) =>
      _t(_K.storeOffersTpl).replaceAll('{names}', names);
  String discountNamed(String name) =>
      _t(_K.discountNamedTpl).replaceAll('{name}', name);

  /// Why the quote carries no discount of the code (the server's `promoNotice`).
  String? promoNotice(String? notice) => switch (notice) {
    'PROMO_STORE_OFFER_BETTER' => _t(_K.promoOfferBetter),
    'PROMO_DISCOUNT_EXCEEDS_TOTAL' => _t(_K.promoTooLarge),
    _ => null,
  };
  String get amTitle => _t(_K.amTitle);
  String get amCurrentTotal => _t(_K.amCurrentTotal);
  String get amNewTotal => _t(_K.amNewTotal);
  String get amCurrentDiscount => _t(_K.amCurrentDiscount);
  String get amNewDiscount => _t(_K.amNewDiscount);
  String get amDiscountSmaller => _t(_K.amDiscountSmaller);
  String get amDiscountGone => _t(_K.amDiscountGone);
  String get amMinimum => _t(_K.amMinimum);
  String get amAccept => _t(_K.amAccept);
  String get amDecline => _t(_K.amDecline);
  String get amDeclineTitle => _t(_K.amDeclineTitle);
  String get amDeclineBody => _t(_K.amDeclineBody);
  String get amDeclineConfirm => _t(_K.amDeclineConfirm);
  String get amDeclineBack => _t(_K.amDeclineBack);
  String get amTimeOver => _t(_K.amTimeOver);
  String get amSheetStale => _t(_K.amSheetStale);
  String get amNoAmounts => _t(_K.amNoAmounts);

  String amRemoved(int old) => _t(_K.amRemovedTpl).replaceAll('{old}', '$old');
  String amReduced(int old, int now) =>
      _t(_K.amReducedTpl)
          .replaceAll('{old}', '$old')
          .replaceAll('{new}', '$now');
  String amReducedSpoken(int old, int now) =>
      _t(_K.amReducedSpokenTpl)
          .replaceAll('{old}', '$old')
          .replaceAll('{new}', '$now');
  String amAnswerBy(String time) =>
      _t(_K.amAnswerByTpl).replaceAll('{time}', time);
  String get amIfCancel => _t(_K.amIfCancel);
  String get amIfRemove => _t(_K.amIfRemove);
  String get amIfExpires => _t(_K.amIfExpires);

  /// Why an answer to a changed order was refused; null for any other code.
  String? amendmentRefusal(String code) => switch (code) {
    'AMENDMENT_NOT_PENDING' => _t(_K.amGoneNotPending),
    'AMENDMENT_CHANGED' => _t(_K.amGoneChanged),
    'AMENDMENT_DEADLINE_PASSED' => _t(_K.amGoneDeadline),
    'ACCEPTANCE_DEADLINE_PASSED' => _t(_K.amGoneAcceptance),
    'ORDER_STATE_CONFLICT' => _t(_K.amGoneState),
    _ => null,
  };

  /// Why a changed order ended, from the order's `closedReason`; null for other reasons.
  String? closedReason(String? code) => switch (code) {
    'AMENDMENT_DECLINED' => _t(_K.closedDeclined),
    'AMENDMENT_RESPONSE_TIMEOUT' => _t(_K.closedNoAnswer),
    'UNAVAILABLE_CANCEL_POLICY' => _t(_K.closedCancelPolicy),
    'UNAVAILABLE_NOTHING_REMAINS' => _t(_K.closedNothing),
    'UNAVAILABLE_MINIMUM_NOT_MET' => _t(_K.closedMinimum),
    _ => null,
  };

  String get missingItemsTitle => _t(_K.missingItemsTitle);
  String get missingRemove => _t(_K.missingRemove);
  String get missingAsk => _t(_K.missingAsk);
  String get missingCancel => _t(_K.missingCancel);
  String get verifyToOrder => _t(_K.verifyToOrder);
  String get orderPlacedTitle => _t(_K.orderPlacedTitle);
  String get orderTitle => _t(_K.orderTitle);
  String orderNumber(String ref) =>
      _t(_K.orderNumberTpl).replaceAll('{ref}', ref);
  String get pinTitle => _t(_K.pinTitle);
  String get pinShow => _t(_K.pinShow);
  String get pinNew => _t(_K.pinNew);
  String get pinIssueLimit => _t(_K.pinIssueLimit);
  String get pinHint => _t(_K.pinHint);
  String get pinExpired => _t(_K.pinExpired);
  String get pinLocked => _t(_K.pinLocked);
  String get pinConfirmed => _t(_K.pinConfirmed);
  String get noOrders => _t(_K.noOrders);
  String get backHome => _t(_K.backHome);
  String get stWaitingForStore => _t(_K.stWaitingForStore);
  String get stBeingPrepared => _t(_K.stBeingPrepared);
  String get stOnTheWay => _t(_K.stOnTheWay);
  String get stDelivered => _t(_K.stDelivered);
  String get stCancelled => _t(_K.stCancelled);
  String get stRejected => _t(_K.stRejected);
  String get stNoResponse => _t(_K.stNoResponse);
  String get stDeliveryFailed => _t(_K.stDeliveryFailed);
  String get stDeliveryProblem => _t(_K.stDeliveryProblem);
  String get stActionRequired => _t(_K.stActionRequired);
  String get stCompletingPayment => _t(_K.stCompletingPayment);
  String get stRefundPending => _t(_K.stRefundPending);
  String get stRefundDone => _t(_K.stRefundDone);
  String get stRefundFailed => _t(_K.stRefundFailed);
  String get errCartFull => _t(_K.errCartFull);
  String get errInvalidSelection => _t(_K.errInvalidSelection);
  String get errItemUnavailable => _t(_K.errItemUnavailable);

  /// A product that needs a prescription is listed but never sold in the app (D-069).
  String get prescriptionNotSold => _t(_K.prescriptionNotSold);
  String get errInsufficientStock => _t(_K.errInsufficientStock);
  String get errStoreClosed => _t(_K.errStoreClosed);
  String get errStoreBusy => _t(_K.errStoreBusy);
  String get errStoreUnavailable => _t(_K.errStoreUnavailable);
  String get errOutsideArea => _t(_K.errOutsideArea);
  String get errPaymentUnavailable => _t(_K.errPaymentUnavailable);
  String get errMinimumOrder => _t(_K.errMinimumOrder);
  String get errCashLimit => _t(_K.errCashLimit);
  String get errCashReview => _t(_K.errCashReview);
  String get errMissingPolicy => _t(_K.errMissingPolicy);
  String get errAddressLimit => _t(_K.errAddressLimit);
  String get errInvalidLocation => _t(_K.errInvalidLocation);
  String get errGone => _t(_K.errGone);
  String get errDeliveryNotReady => _t(_K.errDeliveryNotReady);

  String get reviewTitle => _t(_K.reviewTitle);
  String get yourReview => _t(_K.yourReview);
  String get rateOrder => _t(_K.rateOrder);
  String get editReview => _t(_K.editReview);
  String get storeRatingLabel => _t(_K.storeRatingLabel);
  String get courierRatingLabel => _t(_K.courierRatingLabel);
  String get clearCourierRating => _t(_K.clearCourierRating);
  String get commentLabel => _t(_K.commentLabel);
  String get reviewPrivacy => _t(_K.reviewPrivacy);
  String get sendReview => _t(_K.sendReview);
  String get saveReview => _t(_K.saveReview);
  String get pickStoreRating => _t(_K.pickStoreRating);
  String get reviewThanks => _t(_K.reviewThanks);
  String get reviewHidden => _t(_K.reviewHidden);
  String get errReviewWindow => _t(_K.errReviewWindow);
  String get errReviewEditWindow => _t(_K.errReviewEditWindow);
  String get errReviewsOff => _t(_K.errReviewsOff);
  String get errReviewNotPossible => _t(_K.errReviewNotPossible);
  String starsOf(int n) => _t(_K.starsOfTpl).replaceAll('{n}', '$n');
  String reviewEditUntil(String time) =>
      _t(_K.reviewEditUntilTpl).replaceAll('{time}', time);
  String ratingSummary(String average, int count) =>
      _t(_K.ratingSummaryTpl)
          .replaceAll('{average}', average)
          .replaceAll('{count}', '$count');

  /// Message for a stable API error code, or null when the app has none for it.
  String? forCode(String code) => switch (code) {
    'CASH_ANSWER_NOT_AVAILABLE' => _t(_K.errCashAnswerNotAvailable),
    'CASH_ALREADY_ANSWERED' => _t(_K.errCashAlreadyAnswered),
    'CASH_ANSWER_CLOSED' => _t(_K.errCashAnswerClosed),
    'CASH_ANSWER_AMOUNT_CHANGED' => _t(_K.errCashAnswerChanged),
    'CASH_ANSWER_AMOUNT_INVALID' => _t(_K.errCashAnswerAmount),
    'PAYS_WITH_TOO_LOW' => _t(_K.errPaysWithTooLow),
    'PAYS_WITH_TOO_HIGH' => _t(_K.errPaysWithTooHigh),
    'CASH_ANSWER_TIP_REFUNDED' => _t(_K.errCashTipRefunded),
    'INVALID_CREDENTIALS' => _t(_K.errInvalidCredentials),
    'ACCOUNT_SUSPENDED' => _t(_K.errSuspended),
    'CLIENT_NOT_ALLOWED' => _t(_K.errClientNotAllowed),
    'IDENTIFIER_UNAVAILABLE' => _t(_K.errPhoneTaken),
    'WEAK_PASSWORD' => _t(_K.errWeakPassword),
    'INVALID_PHONE' => _t(_K.errInvalidPhone),
    'VALIDATION_FAILED' => _t(_K.errValidation),
    'RATE_LIMITED' => _t(_K.errRateLimited),
    'OTP_RESEND_TOO_SOON' => _t(_K.errResendTooSoon),
    'OTP_LIMIT_REACHED' => _t(_K.errOtpLimit),
    'VERIFICATION_FAILED' => _t(_K.errVerificationFailed),
    'PIN_LOCKED' => _t(_K.pinLocked),
    'PIN_ISSUE_LIMIT' => _t(_K.pinIssueLimit),
    'HANDOVER_ALREADY_CONFIRMED' => _t(_K.pinConfirmed),
    // Cart, quote and order refusals (ordering, pricing).
    'CART_EMPTY' => _t(_K.cartEmpty),
    'CART_FULL' => _t(_K.errCartFull),
    'INVALID_SELECTION' => _t(_K.errInvalidSelection),
    'ITEM_UNAVAILABLE' => _t(_K.errItemUnavailable),
    'PRESCRIPTION_REQUIRED' => _t(_K.prescriptionNotSold),
    'INSUFFICIENT_STOCK' => _t(_K.errInsufficientStock),
    'STORE_CLOSED' => _t(_K.errStoreClosed),
    'STORE_BUSY' => _t(_K.errStoreBusy),
    'STORE_UNAVAILABLE' => _t(_K.errStoreUnavailable),
    // A branch with only its own couriers, and none now (D-014).
    'DELIVERY_UNAVAILABLE' => _t(_K.errStoreCannotDeliver),
    // The store is limited for a reason the customer is not told (D-074).
    'STORE_NOT_TAKING_ORDERS' => _t(_K.errStoreNotTakingOrders),
    'OUTSIDE_SERVICE_AREA' => _t(_K.errOutsideArea),
    'ADDRESS_MARKET_MISMATCH' => _t(_K.errAddressOtherMarket),
    'ADDRESS_MARKET_UNAVAILABLE' ||
    'MARKET_NOT_SERVING_LOCATION' => _t(_K.errMarketUnavailable),
    'MARKET_AMBIGUOUS' => _t(_K.chooseMarket),
    'SEARCH_QUERY_INVALID' => _t(_K.errSearchQuery),
    'SEARCH_TIMEOUT' => _t(_K.errSearchTimeout),
    'PAYMENT_METHOD_UNAVAILABLE' => _t(_K.errPaymentUnavailable),
    'MINIMUM_ORDER_NOT_MET' => _t(_K.errMinimumOrder),
    'CASH_ORDER_LIMIT' => _t(_K.errCashLimit),
    'CASH_ORDER_VALUE_LIMIT' => _t(_K.errCashValueLimit),
    'CASH_ORDER_FREQUENCY_LIMIT' => _t(_K.errCashFrequencyLimit),
    'CASH_ORDER_REVIEW_REQUIRED' => _t(_K.errCashReview),
    'PHONE_NOT_VERIFIED' => _t(_K.verifyToOrder),
    'ORDER_HOURLY_LIMIT' => _t(_K.errOrderHourly),
    'MISSING_ITEMS_POLICY_REQUIRED' => _t(_K.errMissingPolicy),
    'QUOTE_CHANGED' => _t(_K.quoteChanged),
    'PROMO_CODE_UNKNOWN' => _t(_K.promoUnknown),
    'PROMO_CODE_ENDED' => _t(_K.promoEnded),
    'PROMO_CODE_EXHAUSTED' => _t(_K.promoExhausted),
    'PROMO_CODE_NOT_APPLICABLE' => _t(_K.promoNotApplicable),
    'PROMO_CODE_ALREADY_USED' => _t(_K.promoUsed),
    'PROMO_CODE_STORE_COURIER' => _t(_K.promoStoreCourier),
    'ADDRESS_LIMIT_REACHED' => _t(_K.errAddressLimit),
    'INVALID_LOCATION' => _t(_K.errInvalidLocation),
    'STORE_NOT_FOUND' ||
    'PRODUCT_NOT_FOUND' ||
    'CART_ITEM_NOT_FOUND' => _t(_K.errGone),
    'PRICING_NOT_CONFIGURED' => _t(_K.errDeliveryNotReady),
    'REVIEW_WINDOW_CLOSED' => _t(_K.errReviewWindow),
    'REVIEW_EDIT_WINDOW_CLOSED' => _t(_K.errReviewEditWindow),
    'REVIEW_HIDDEN' => _t(_K.reviewHidden),
    'REVIEWS_DISABLED' => _t(_K.errReviewsOff),
    'REVIEW_ORDER_NOT_COMPLETED' ||
    'REVIEW_ORDER_NOT_DELIVERED' ||
    'REVIEW_NO_COURIER' => _t(_K.errReviewNotPossible),
    _ => _later.error(code),
  };

  String prepTime(int minutes) =>
      _t(_K.prepTimeTpl).replaceAll('{n}', '$minutes');
  String get instructionsTitle => _t(_K.instructionsTitle);
  String get callOnArrival => _t(_K.callOnArrival);
  String get doNotRing => _t(_K.doNotRing);
  String get freeDelivery => _t(_K.freeDelivery);
  String deliveryCost(String amount) =>
      _t(_K.deliveryCostTpl).replaceAll('{amount}', amount);

  /// The words for a delivery instruction code; null for one this app does not know yet.
  String? deliveryInstruction(String code) => switch (code) {
    'CALL_ON_ARRIVAL' => callOnArrival,
    'DO_NOT_RING' => doNotRing,
    _ => null,
  };
  String minimumOrder(String amount) =>
      _t(_K.minimumOrderTpl).replaceAll('{amount}', amount);
  String viewCart(int count) => _t(_K.viewCartTpl).replaceAll('{n}', '$count');
  String chooseRange(int min, int max) =>
      _t(_K.chooseRangeTpl)
          .replaceAll('{min}', '$min')
          .replaceAll('{max}', '$max');
  String chooseUpTo(int max) =>
      _t(_K.chooseUpToTpl).replaceAll('{max}', '$max');

  /// The customer-facing order status the API computes (never derived on the device).
  String orderStatus(String customerStatus) => switch (customerStatus) {
    'WAITING_FOR_STORE' => _t(_K.stWaitingForStore),
    'BEING_PREPARED' => _t(_K.stBeingPrepared),
    'READY_FINDING_COURIER' => _t(_K.stReadyFinding),
    'READY_COURIER_ASSIGNED' => _t(_K.stReadyAssigned),
    'ON_THE_WAY' => _t(_K.stOnTheWay),
    'DELIVERED' => _t(_K.stDelivered),
    'CANCELLED' => _t(_K.stCancelled),
    'REJECTED_BY_STORE' => _t(_K.stRejected),
    'STORE_DID_NOT_RESPOND' => _t(_K.stNoResponse),
    'DELIVERY_FAILED' => _t(_K.stDeliveryFailed),
    'DELIVERY_PROBLEM' => _t(_K.stDeliveryProblem),
    'ACTION_REQUIRED' => _t(_K.stActionRequired),
    'COMPLETING_PAYMENT' => _t(_K.stCompletingPayment),
    'CANCELLED_REFUND_PENDING' => _t(_K.stRefundPending),
    'CANCELLED_REFUND_SUCCEEDED' => _t(_K.stRefundDone),
    'CANCELLED_REFUND_FAILED' => _t(_K.stRefundFailed),
    'SCHEDULED' => _later.scheduled,
    _ => customerStatus,
  };

  String get errOffline => _t(_K.errOffline);
  String get errSessionEnded => _t(_K.errSessionEnded);
  String errGeneric(String? requestId) => requestId == null
      ? _t(_K.errGeneric)
      : '${_t(_K.errGeneric)} (${_t(_K.reference)}: $requestId)';
}

enum _K {
  outsideDelivery,
  outsideMovePin,
  farAway,
  paysExactLine,
  errCashTipRefunded,
  paysWithTitle,
  paysWithUnknown,
  paysWithExact,
  paysWithOther,
  paysWithAmount,
  paysWithTooLow,
  paysWithLineTpl,
  cashCardTitle,
  cashQuestionTpl,
  cashExtraQuestionTpl,
  cashCorrect,
  cashTip,
  cashNotTip,
  cashOtherAmount,
  cashPaidField,
  cashPaidInvalidTpl,
  cashSend,
  cashSaved,
  cashSaidCorrect,
  cashSaidTip,
  cashSaidNotTip,
  cashSaidWrong,
  errCashAnswerNotAvailable,
  errCashAlreadyAnswered,
  errCashAnswerClosed,
  errCashAnswerChanged,
  errCashAnswerAmount,
  errPaysWithTooLow,
  errPaysWithTooHigh,
  amTitle,
  amRemovedTpl,
  amReducedTpl,
  amReducedSpokenTpl,
  amCurrentTotal,
  amNewTotal,
  amCurrentDiscount,
  amNewDiscount,
  amDiscountSmaller,
  amDiscountGone,
  amAnswerByTpl,
  amIfCancel,
  amIfRemove,
  amIfExpires,
  amMinimum,
  amAccept,
  amDecline,
  amDeclineTitle,
  amDeclineBody,
  amDeclineConfirm,
  amDeclineBack,
  amTimeOver,
  amSheetStale,
  amNoAmounts,
  amGoneNotPending,
  amGoneChanged,
  amGoneDeadline,
  amGoneAcceptance,
  amGoneState,
  closedDeclined,
  closedNoAnswer,
  closedCancelPolicy,
  closedNothing,
  closedMinimum,
  ntOrderRevised,
  ntAmendmentRequested,
  phone,
  phoneHint,
  password,
  passwordRule,
  name,
  signIn,
  signInTitle,
  noAccount,
  register,
  registerTitle,
  haveAccount,
  forgotPassword,
  resetTitle,
  resetIntro,
  sendCode,
  resendCode,
  code,
  codeSent,
  newPassword,
  savePassword,
  passwordChanged,
  verifyTitle,
  verifyIntro,
  verifyNoCodeYet,
  confirm,
  signOut,
  signOutConfirm,
  retry,
  loadFailed,
  homeComingSoon,
  required,
  codeFormat,
  mfaNotSupported,
  welcome,
  errInvalidCredentials,
  errSuspended,
  errClientNotAllowed,
  errPhoneTaken,
  errWeakPassword,
  errInvalidPhone,
  errValidation,
  errRateLimited,
  errOrderHourly,
  errResendTooSoon,
  errOtpLimit,
  errVerificationFailed,
  errOffline,
  errSessionEnded,
  errGeneric,
  navHome,
  navOrders,
  navSearch,
  searchMenu,
  clearSearch,
  noResultsTitle,
  noProductFound,
  fromPriceTpl,
  increase,
  decrease,
  orderItems,
  orderSummary,
  stReadyFinding,
  stReadyAssigned,
  stepSent,
  stepPreparing,
  stepOnTheWay,
  stepDelivered,
  later,
  verifyBanner,
  verifyNow,
  deliverTo,
  changeAddress,
  noAddressTitle,
  noAddressBody,
  addAddress,
  notCovered,
  noStores,
  chooseMarket,
  storeOpen,
  storeBusy,
  storeClosedNow,
  storeTemporarilyClosed,
  storeUnavailableShort,
  prepTimeTpl,
  instructionsTitle,
  callOnArrival,
  doNotRing,
  freeDelivery,
  deliveryCostTpl,
  minimumOrderTpl,
  viewCartTpl,
  myOrders,
  notifications,
  markAllRead,
  noNotifications,
  ntOrderAccepted,
  ntOrderRejected,
  ntOrderExpired,
  ntOrderCancelled,
  ntOrderOnTheWay,
  ntOrderDelivered,
  ntOrderNotDelivered,
  ntCourierMessage,
  yourCourier,
  ntSupportReplied,
  ntSupportResolved,
  ntCourierApproved,
  ntCourierRejected,
  ntCourierSuspended,
  ntCourierReinstated,
  ntContactChanged,
  ntStoreApproved,
  ntStoreRejected,
  ntMfaReset,
  ntMfaEnabled,
  ntMfaDisabled,
  ntRecoveryCodes,
  addressesTitle,
  defaultAddress,
  newAddressTitle,
  addressLabel,
  addressDetails,
  optionalField,
  fieldRegion,
  fieldCity,
  fieldDistrict,
  fieldStreet,
  fieldBuilding,
  fieldFloor,
  fieldUnit,
  fieldPostalCode,
  fieldLandmark,
  courierNotes,
  useMyLocation,
  chooseOnMap,
  adjustOnMap,
  mapPickerTitle,
  mapPickerLabel,
  mapHint,
  mapConfirm,
  mapLoadFailed,
  mapLocationOutside,
  mapPointOutside,
  mapPreviewLabel,
  useDevLocation,
  locationCaptured,
  locationNeeded,
  saveAddress,
  detailsRule,
  locServicesOff,
  locDenied,
  locDeniedForever,
  locUnavailable,
  allCategories,
  noProducts,
  storeNotTakingOrders,
  addToCart,
  chooseOne,
  chooseRangeTpl,
  chooseUpToTpl,
  unavailable,
  quantity,
  replaceCartTitle,
  replaceCartBody,
  replaceCartConfirm,
  cartAddressTitle,
  cartAddressBody,
  keepAddress,
  emptyCart,
  errAddressOtherMarket,
  errMarketUnavailable,
  cancel,
  cancelOrder,
  cancelOrderTitle,
  cancelOrderNoFee,
  cancelOrderConfirm,
  keepOrder,
  cancelAccepted,
  cancelChanged,
  addedToCart,
  cartTitle,
  cartEmpty,
  browseStores,
  remove,
  itemUnavailable,
  clearCart,
  goToCheckout,
  pricesAtCheckout,
  checkoutTitle,
  payCash,
  trackingTitle,
  trackingNotStarted,
  trackingUnavailable,
  trackingLastKnown,
  trackingOnTheWay,
  trackingMapLabel,
  trackingMetersTpl,
  trackingKilometersTpl,
  trackingSecondsTpl,
  trackingEtaTpl,
  trackingRoadMetersTpl,
  trackingRoadKilometersTpl,
  mapZoomIn,
  mapZoomOut,
  mapSearch,
  mapSearchNone,
  mapSearchClear,
  mapNearTpl,
  trackingMinutesTpl,
  subtotal,
  discount,
  deliveryFee,
  serviceFee,
  tax,
  cashRounding,
  total,
  placeOrder,
  quoteChanged,
  promoCode,
  applyCode,
  removeCode,
  promoOfferBetter,
  promoTooLarge,
  promoUnknown,
  promoEnded,
  promoExhausted,
  promoNotApplicable,
  promoUsed,
  promoStoreCourier,
  storeOffersTpl,
  discountNamedTpl,
  missingItemsTitle,
  missingRemove,
  missingAsk,
  missingCancel,
  verifyToOrder,
  orderPlacedTitle,
  orderTitle,
  orderNumberTpl,
  pinTitle,
  pinShow,
  pinNew,
  pinIssueLimit,
  pinHint,
  pinExpired,
  pinLocked,
  pinConfirmed,
  noOrders,
  backHome,
  stWaitingForStore,
  stBeingPrepared,
  stOnTheWay,
  stDelivered,
  stCancelled,
  stRejected,
  stNoResponse,
  stDeliveryFailed,
  stDeliveryProblem,
  stActionRequired,
  stCompletingPayment,
  stRefundPending,
  stRefundDone,
  stRefundFailed,
  errCartFull,
  errInvalidSelection,
  errItemUnavailable,
  prescriptionNotSold,
  errInsufficientStock,
  errStoreClosed,
  errStoreCannotDeliver,
  errStoreNotTakingOrders,
  errStoreBusy,
  errStoreUnavailable,
  errOutsideArea,
  errPaymentUnavailable,
  errMinimumOrder,
  errCashLimit,
  errCashReview,
  errCashValueLimit,
  errCashFrequencyLimit,
  errMissingPolicy,
  errAddressLimit,
  errInvalidLocation,
  errGone,
  errDeliveryNotReady,
  reference,
  reviewTitle,
  yourReview,
  rateOrder,
  editReview,
  storeRatingLabel,
  courierRatingLabel,
  clearCourierRating,
  commentLabel,
  reviewPrivacy,
  sendReview,
  saveReview,
  pickStoreRating,
  reviewThanks,
  reviewHidden,
  starsOfTpl,
  reviewEditUntilTpl,
  ratingSummaryTpl,
  errReviewWindow,
  errReviewEditWindow,
  errReviewsOff,
  errReviewNotPossible,
  openNowTitle,
  fourStars,
  storesTitle,
  noMatchingStores,
  clearFilters,
  nothingOpen,
  activeOrder,
  loadingMore,
  searchHint,
  searchPrompt,
  recentSearches,
  clearRecentSearches,
  noSearchResults,
  moreMatches,
  errSearchQuery,
  errSearchTimeout,
  opensTodayTpl,
  opensTomorrowTpl,
  opensOnTpl,
  sunday,
  monday,
  tuesday,
  wednesday,
  thursday,
  friday,
  saturday,
}

const _ar = <_K, String>{
  _K.paysExactLine: 'ستدفع المبلغ بالضبط',
  _K.errCashTipRefunded:
      'هذا المبلغ يُعاد إليك، فلا يمكن أن يكون إكرامية أيضًا',
  _K.paysWithTitle: 'بأي مبلغ ستدفع؟ (اختياري)',
  _K.paysWithUnknown: 'لا أعرف',
  _K.paysWithExact: 'المبلغ بالضبط',
  _K.paysWithOther: 'مبلغ أكتبه',
  _K.paysWithAmount: 'المبلغ الذي ستدفع به',
  _K.paysWithTooLow: 'اكتب مبلغًا لا يقل عن الإجمالي',
  _K.paysWithLineTpl: 'ستدفع بمبلغ {amount}',
  _K.cashCardTitle: 'النقد الذي دفعته',
  _K.cashQuestionTpl: 'سجّل المندوب {amount}. هل هذا صحيح؟',
  _K.cashExtraQuestionTpl: 'دفعت {amount} أكثر من الإجمالي. ما هي هذه الزيادة؟',
  _K.cashCorrect: 'نعم، صحيح',
  _K.cashTip: 'إكرامية للمندوب',
  _K.cashNotTip: 'ليست إكرامية، أريد استردادها',
  _K.cashOtherAmount: 'دفعت مبلغًا آخر',
  _K.cashPaidField: 'المبلغ الذي دفعته',
  _K.cashPaidInvalidTpl: 'اكتب المبلغ الذي دفعته، ويجب أن يختلف عن {amount}',
  _K.cashSend: 'إرسال',
  _K.cashSaved: 'شكرًا، حفظنا ردّك',
  _K.cashSaidCorrect: 'قلت إن المبلغ المسجَّل صحيح: {amount}',
  _K.cashSaidTip: 'قلت إن الزيادة {amount} إكرامية للمندوب',
  _K.cashSaidNotTip: 'قلت إن الزيادة {amount} ليست إكرامية. ستتحقق واصل من ذلك',
  _K.cashSaidWrong: 'قلت إنك دفعت {amount}. ستتحقق واصل من ذلك',
  _K.errCashAnswerNotAvailable: 'لا يمكن الرد على النقد لهذا الطلب',
  _K.errCashAlreadyAnswered: 'سبق أن رددت على هذا الطلب',
  _K.errCashAnswerClosed: 'انتهى وقت الرد على هذا الطلب',
  _K.errCashAnswerChanged: 'تغيّر المبلغ المسجَّل. راجعه ثم أجب من جديد',
  _K.errCashAnswerAmount: 'المبلغ المكتوب غير صالح',
  _K.errPaysWithTooLow: 'المبلغ الذي ستدفع به أقل من الإجمالي',
  _K.errPaysWithTooHigh: 'المبلغ الذي ستدفع به أكبر من المسموح',
  _K.amTitle: 'لا يستطيع المتجر توفير جزء من طلبك',
  _K.amRemovedTpl: 'حُذف (كان {old})',
  _K.amReducedTpl: 'كان {old}، وأصبح {new}',
  _K.amReducedSpokenTpl: 'كان {old}، وأصبح {new}',
  _K.amCurrentTotal: 'المجموع الحالي',
  _K.amNewTotal: 'المجموع الجديد',
  _K.amCurrentDiscount: 'الخصم الحالي',
  _K.amNewDiscount: 'الخصم بعد التغيير',
  _K.amDiscountSmaller: 'سيصبح الخصم أقل.',
  _K.amDiscountGone: 'لن يبقى أي خصم.',
  _K.amAnswerByTpl: 'أجب قبل {time}.',
  _K.amIfCancel: 'إذا لم تجب حتى ذلك الوقت فسيُلغى الطلب.',
  _K.amIfRemove:
      'إذا لم تجب حتى ذلك الوقت فستُحذف المنتجات الناقصة ويستمر الطلب.',
  _K.amIfExpires: 'إذا لم تجب حتى ذلك الوقت فسيُلغى الطلب، لأن مهلة قبول المتجر له تنتهي في اللحظة نفسها.',
  _K.amMinimum: 'إذا كان ما يتبقى أقل من الحد الأدنى للطلب في المتجر فسيُلغى الطلب، حتى لو قبلت.',
  _K.amAccept: 'اقبل التغيير',
  _K.amDecline: 'ارفض وألغِ الطلب',
  _K.amDeclineTitle: 'إلغاء الطلب كله؟',
  _K.amDeclineBody: 'رفض التغيير يلغي طلبك كله، وليس المنتجات الناقصة فقط.',
  _K.amDeclineConfirm: 'نعم، ألغِ الطلب كله',
  _K.amDeclineBack: 'رجوع',
  _K.amTimeOver: 'انتهى وقت الرد.',
  _K.amSheetStale:
      'لم يعد هذا التغيير هو المعروض. أغلق هذه النافذة واقرأ الطلب من جديد.',
  _K.amNoAmounts: 'تعذّر تحميل الأسعار. حاول مرة أخرى لتتمكن من الرد.',
  _K.amGoneNotPending: 'لم يعد هذا التغيير بانتظار رد. راجع حالة الطلب.',
  _K.amGoneChanged:
      'اقترح المتجر تغييرًا مختلفًا. لم يُسجَّل أي رد: اقرأ التغيير الجديد.',
  _K.amGoneDeadline: 'انتهى وقت الرد على هذا التغيير، ولم يُسجَّل ردك.',
  _K.amGoneAcceptance: 'انتهت مهلة قبول المتجر للطلب، ولم يُسجَّل ردك.',
  _K.amGoneState: 'تغيّرت حالة الطلب ولم يُسجَّل ردك. راجع الحالة.',
  _K.closedDeclined: 'رفضت التغيير، فأُلغي الطلب.',
  _K.closedNoAnswer: 'لم يصل رد على التغيير في الوقت المحدد، فأُلغي الطلب.',
  _K.closedCancelPolicy:
      'نفدت بعض المنتجات وكنت قد اخترت إلغاء الطلب في هذه الحالة.',
  _K.closedNothing: 'لم يستطع المتجر توفير أي من المنتجات، فأُلغي الطلب.',
  _K.closedMinimum:
      'ما يستطيع المتجر توفيره أقل من الحد الأدنى للطلب، فأُلغي الطلب.',
  _K.ntOrderRevised: 'عدّل المتجر طلبك لأن بعض المنتجات غير متوفرة.',
  _K.ntAmendmentRequested: 'المتجر يطلب موافقتك على تغيير في طلبك.',
  _K.phone: 'رقم الجوال',
  _K.phoneHint: '77x xxx xxx',
  _K.password: 'كلمة المرور',
  _K.passwordRule: '10 أحرف على الأقل',
  _K.name: 'الاسم',
  _K.signIn: 'تسجيل الدخول',
  _K.signInTitle: 'مرحبًا بعودتك',
  _K.noAccount: 'ليس لديك حساب؟ أنشئ حسابًا',
  _K.register: 'إنشاء الحساب',
  _K.registerTitle: 'حساب جديد',
  _K.haveAccount: 'لديك حساب؟ سجّل الدخول',
  _K.forgotPassword: 'نسيت كلمة المرور؟',
  _K.resetTitle: 'استعادة كلمة المرور',
  _K.resetIntro: 'أدخل رقم جوالك وسنرسل لك رمزًا إن كان مسجلًا.',
  _K.sendCode: 'إرسال الرمز',
  _K.resendCode: 'إعادة إرسال الرمز',
  _K.code: 'رمز التحقق',
  _K.codeSent: 'أرسلنا رمزًا إلى جوالك.',
  _K.newPassword: 'كلمة المرور الجديدة',
  _K.savePassword: 'حفظ كلمة المرور',
  _K.passwordChanged: 'تم تغيير كلمة المرور. سجّل الدخول بها.',
  _K.verifyTitle: 'تأكيد رقم الجوال',
  _K.verifyIntro: 'أدخل الرمز المكوّن من 6 أرقام الذي أرسلناه إلى هاتفك.',
  _K.verifyNoCodeYet: 'اطلب رمزًا لتأكيد رقم جوالك.',
  _K.confirm: 'تأكيد',
  _K.signOut: 'تسجيل الخروج',
  _K.signOutConfirm: 'هل تريد تسجيل الخروج من هذا الحساب؟',
  _K.retry: 'إعادة المحاولة',
  _K.loadFailed: 'تعذّر تحميل حسابك.',
  _K.homeComingSoon: 'تصفّح المتاجر قادم قريبًا.',
  _K.required: 'هذا الحقل مطلوب',
  _K.codeFormat: 'الرمز 6 أرقام',
  _K.mfaNotSupported:
      'هذا الحساب يتطلب تحققًا إضافيًا ولا يمكن استخدامه في هذا التطبيق.',
  _K.welcome: 'أهلًا {name}',
  _K.errInvalidCredentials: 'رقم الجوال أو كلمة المرور غير صحيحة.',
  _K.errSuspended: 'هذا الحساب موقوف. تواصل مع الدعم.',
  _K.errClientNotAllowed: 'لا يمكن استخدام هذا الحساب في تطبيق العملاء.',
  _K.errPhoneTaken: 'هذا الرقم مسجل مسبقًا. سجّل الدخول أو استعد كلمة المرور.',
  _K.errWeakPassword:
      'كلمة المرور ضعيفة. اختر كلمة أطول ولا تحتوي على رقم جوالك.',
  _K.errInvalidPhone: 'رقم الجوال غير صحيح.',
  _K.errValidation: 'تحقق من البيانات المدخلة.',
  _K.errRateLimited: 'محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا.',
  _K.errOrderHourly: 'أرسلت طلبات كثيرة خلال وقت قصير. حاول مجددًا بعد ساعة.',
  _K.errResendTooSoon: 'انتظر قليلًا قبل طلب رمز جديد.',
  _K.errOtpLimit: 'تجاوزت عدد الرموز المسموح. حاول لاحقًا.',
  _K.errVerificationFailed: 'الرمز غير صحيح أو منتهي الصلاحية.',
  _K.errOffline: 'لا يوجد اتصال بالإنترنت. تحقق من اتصالك ثم حاول مجددًا.',
  _K.errSessionEnded: 'انتهت الجلسة. سجّل الدخول مجددًا.',
  _K.errGeneric: 'حدث خطأ غير متوقع.',
  _K.navHome: 'الرئيسية',
  _K.navOrders: 'الطلبات',
  _K.navSearch: 'البحث',
  _K.searchMenu: 'ابحث في القائمة',
  _K.clearSearch: 'مسح البحث',
  _K.noResultsTitle: 'لا توجد نتائج',
  _K.noProductFound: 'لا يوجد صنف بهذا الاسم في هذا المتجر. جرّب كلمة أخرى.',
  _K.fromPriceTpl: 'من {amount}',
  _K.increase: 'زيادة الكمية',
  _K.decrease: 'إنقاص الكمية',
  _K.orderItems: 'الأصناف',
  _K.orderSummary: 'ملخص المبلغ',
  _K.stReadyFinding: 'طلبك جاهز ونبحث عن مندوب',
  _K.stReadyAssigned: 'طلبك جاهز والمندوب في طريقه إلى المتجر',
  _K.stepSent: 'أُرسل',
  _K.stepPreparing: 'التحضير',
  _K.stepOnTheWay: 'في الطريق',
  _K.stepDelivered: 'وصل',
  _K.later: 'لاحقًا',
  _K.verifyBanner: 'أكّد رقم جوالك لتتمكن من الطلب.',
  _K.verifyNow: 'تأكيد الرقم',
  _K.deliverTo: 'التوصيل إلى',
  _K.changeAddress: 'تغيير',
  _K.noAddressTitle: 'أين نوصل طلبك؟',
  _K.noAddressBody: 'أضف عنوان التوصيل لعرض المتاجر القريبة.',
  _K.addAddress: 'إضافة عنوان',
  _K.notCovered: 'لا نوصل إلى هذا العنوان حاليًا.',
  _K.noStores: 'لا توجد متاجر توصل إلى هنا بعد.',
  _K.openNowTitle: 'مفتوح الآن',
  _K.fourStars: '4 نجوم فأكثر',
  _K.storesTitle: 'المتاجر',
  _K.noMatchingStores: 'لا توجد متاجر تطابق التصفية.',
  _K.clearFilters: 'إزالة التصفية',
  _K.nothingOpen: 'لا يوجد متجر مفتوح الآن. اختر نوعًا لرؤية متاجره.',
  _K.activeOrder: 'طلب جارٍ',
  _K.loadingMore: 'جارٍ تحميل المزيد',
  _K.searchHint: 'ابحث عن متجر أو منتج',
  _K.searchPrompt: 'اكتب حرفين على الأقل من اسم المتجر أو المنتج أو وصفه.',
  _K.recentSearches: 'عمليات البحث الأخيرة',
  _K.clearRecentSearches: 'مسح',
  _K.noSearchResults: 'لا توجد نتائج تطابق بحثك عند هذا العنوان.',
  _K.moreMatches: 'منتجات أخرى مطابقة في المتجر',
  _K.errSearchQuery: 'جرّب بحثًا أقصر: من حرفين، وست كلمات على الأكثر.',
  _K.errSearchTimeout: 'استغرق البحث وقتًا طويلًا. جرّب كلمة أطول أو مختلفة.',
  _K.opensTodayTpl: 'يفتح الساعة {time}',
  _K.opensTomorrowTpl: 'يفتح غدًا الساعة {time}',
  _K.opensOnTpl: 'يفتح يوم {day} الساعة {time}',
  _K.sunday: 'الأحد',
  _K.monday: 'الاثنين',
  _K.tuesday: 'الثلاثاء',
  _K.wednesday: 'الأربعاء',
  _K.thursday: 'الخميس',
  _K.friday: 'الجمعة',
  _K.saturday: 'السبت',
  _K.chooseMarket: 'أكثر من منطقة خدمة تغطي هذا العنوان. اختر واحدة:',
  _K.storeOpen: 'مفتوح',
  _K.storeBusy: 'مشغول الآن',
  _K.storeClosedNow: 'مغلق الآن',
  _K.storeTemporarilyClosed: 'مغلق مؤقتًا',
  _K.storeUnavailableShort: 'غير متاح',
  _K.prepTimeTpl: 'تحضير {n} دقيقة',
  _K.instructionsTitle: 'تعليمات للمندوب (اختياري)',
  _K.callOnArrival: 'اتصل عند الوصول',
  _K.doNotRing: 'لا تقرع الجرس',
  _K.freeDelivery: 'توصيل مجاني',
  _K.deliveryCostTpl: 'التوصيل {amount}',
  _K.minimumOrderTpl: 'الحد الأدنى للطلب {amount}',
  _K.viewCartTpl: 'السلة ({n})',
  _K.myOrders: 'طلباتي',
  _K.notifications: 'الإشعارات',
  _K.markAllRead: 'تحديد الكل كمقروء',
  _K.noNotifications: 'لا توجد إشعارات بعد.',
  _K.ntOrderAccepted: 'قبل المتجر طلبك ويجري تجهيزه.',
  _K.ntOrderRejected: 'اعتذر المتجر عن تنفيذ طلبك.',
  _K.ntOrderExpired: 'لم يرد المتجر في الوقت المحدد، فأُلغي طلبك.',
  _K.ntOrderCancelled: 'أُلغي طلبك.',
  _K.ntOrderOnTheWay: 'طلبك في الطريق إليك.',
  _K.ntOrderDelivered: 'تم توصيل طلبك. بالهناء والعافية!',
  _K.ntOrderNotDelivered: 'تعذّر توصيل طلبك.',
  _K.ntCourierMessage: 'كتب لك المندوب رسالة.',
  _K.yourCourier: 'مندوبك',
  _K.ntSupportReplied: 'ردّ الدعم على طلبك.',
  _K.ntSupportResolved: 'حلّ الدعم طلبك.',
  _K.ntStoreApproved: 'تمت الموافقة على متجرك.',
  _K.ntStoreRejected: 'لم تتم الموافقة على طلب متجرك.',
  _K.ntCourierApproved: 'تمت الموافقة على طلبك للعمل مندوبًا.',
  _K.ntCourierRejected: 'لم تتم الموافقة على طلبك للعمل مندوبًا.',
  _K.ntCourierSuspended: 'تم إيقاف حسابك كمندوب.',
  _K.ntCourierReinstated: 'تمت إعادة تفعيل حسابك كمندوب.',
  _K.ntContactChanged:
      'تم تغيير رقم الهاتف أو البريد في حسابك. إن لم تكن أنت فتواصل مع الدعم.',
  _K.ntMfaReset: 'أزال الدعم خطوة التحقق الثانية من حسابك.',
  _K.ntMfaEnabled: 'أضيفت خطوة تحقق ثانية إلى حسابك.',
  _K.ntMfaDisabled: 'أوقفت خطوة التحقق الثانية في حسابك.',
  _K.ntRecoveryCodes: 'استُبدلت رموز الاسترداد لحسابك.',
  _K.addressesTitle: 'عناوين التوصيل',
  _K.defaultAddress: 'الافتراضي',
  _K.newAddressTitle: 'عنوان جديد',
  _K.addressLabel: 'اسم العنوان (مثل: المنزل)',
  _K.addressDetails: 'وصف المكان وأقرب معلم',
  _K.optionalField: 'اختياري',
  _K.fieldRegion: 'المحافظة / المنطقة',
  _K.fieldCity: 'المدينة',
  _K.fieldDistrict: 'المديرية / الحي',
  _K.fieldStreet: 'الشارع',
  _K.fieldBuilding: 'المبنى',
  _K.fieldFloor: 'الطابق',
  _K.fieldUnit: 'الشقة / الوحدة',
  _K.fieldPostalCode: 'الرمز البريدي',
  _K.fieldLandmark: 'معلم قريب',
  _K.courierNotes: 'ملاحظات للمندوب (اختياري)',
  _K.chooseOnMap: 'اختيار الموقع على الخريطة',
  _K.adjustOnMap: 'تعديل الموقع على الخريطة',
  _K.mapPickerTitle: 'موقع التوصيل',
  _K.mapPickerLabel: 'خريطة، حرّكها لوضع الدبوس على موقع التوصيل',
  _K.outsideDelivery: 'هذا الموقع خارج منطقة التوصيل. اختر موقعًا آخر.',
  _K.outsideMovePin: 'خارج منطقة التوصيل. حرّك الدبوس إلى موقع آخر.',
  _K.farAway: 'هذا العنوان بعيد عن مكانك الحالي. هل هو العنوان الصحيح؟',
  _K.mapHint: 'حرّك الخريطة حتى يشير الدبوس إلى موقع التوصيل.',
  _K.mapConfirm: 'تأكيد هذا الموقع',
  _K.mapLoadFailed: 'تعذّر تحميل الخريطة. يمكنك الرجوع واستخدام موقعك الحالي.',
  _K.mapLocationOutside: 'موقعك الحالي خارج المنطقة التي تغطيها الخريطة.',
  _K.mapPointOutside: 'هذا الموقع خارج المنطقة التي تغطيها الخريطة.',
  _K.mapPreviewLabel: 'خريطة تبيّن الموقع المحدد',
  _K.useMyLocation: 'استخدام موقعي الحالي',
  _K.useDevLocation: 'موقع تجريبي (عدن - كريتر)',
  _K.locationCaptured: 'تم تحديد الموقع',
  _K.locationNeeded: 'حدد الموقع أولًا',
  _K.saveAddress: 'حفظ العنوان',
  _K.detailsRule: '5 أحرف على الأقل',
  _K.locServicesOff: 'خدمة الموقع متوقفة. فعّلها ثم حاول مجددًا.',
  _K.locDenied: 'لم يُسمح بالوصول إلى الموقع.',
  _K.locDeniedForever: 'الوصول إلى الموقع مرفوض. فعّله من إعدادات التطبيق.',
  _K.locUnavailable: 'تعذّر تحديد موقعك. حاول مجددًا.',
  _K.allCategories: 'الكل',
  _K.noProducts: 'لا توجد منتجات متاحة.',
  _K.storeNotTakingOrders: 'المتجر لا يستقبل الطلبات الآن، يمكنك التصفح.',
  _K.addToCart: 'إضافة إلى السلة',
  _K.chooseOne: 'اختر واحدًا',
  _K.chooseRangeTpl: 'اختر من {min} إلى {max}',
  _K.chooseUpToTpl: 'اختياري، حتى {max}',
  _K.unavailable: 'غير متوفر',
  _K.quantity: 'الكمية',
  _K.replaceCartTitle: 'بدء سلة جديدة؟',
  _K.replaceCartBody:
      'سلتك فيها منتجات من متجر آخر. هل تريد حذفها وإضافة هذا المنتج؟',
  _K.replaceCartConfirm: 'سلة جديدة',
  _K.cartAddressTitle: 'السلة لا تصل إلى هذا العنوان',
  _K.cartAddressBody: 'متجر سلتك لا يوصل إلى العنوان الجديد. أبقِ العنوان السابق أو أفرغ السلة.',
  _K.keepAddress: 'العنوان السابق',
  _K.emptyCart: 'إفراغ السلة',
  _K.errAddressOtherMarket: 'هذا المتجر خارج منطقة خدمة عنوانك.',
  _K.errMarketUnavailable: 'منطقة الخدمة المختارة لا توصل إلى هذا العنوان. اختر منطقة أو عنوانًا آخر.',
  _K.cancel: 'إلغاء',
  _K.cancelOrder: 'إلغاء الطلب',
  _K.cancelOrderTitle: 'إلغاء هذا الطلب؟',
  _K.cancelOrderNoFee: 'لا توجد أي رسوم على الإلغاء.',
  _K.cancelOrderConfirm: 'نعم، ألغِ الطلب',
  _K.keepOrder: 'الإبقاء على الطلب',
  _K.cancelAccepted: 'قبل المتجر طلبك، فلا يمكن إلغاؤه من هنا. تواصل مع الدعم إذا احتجت إلى المساعدة.',
  _K.cancelChanged: 'تغيّرت حالة الطلب ولم يتم الإلغاء. راجع الحالة، وتواصل مع الدعم إذا احتجت إلى المساعدة.',
  _K.addedToCart: 'أُضيف إلى السلة',
  _K.cartTitle: 'السلة',
  _K.cartEmpty: 'سلتك فارغة.',
  _K.browseStores: 'تصفّح المتاجر',
  _K.remove: 'حذف',
  _K.itemUnavailable: 'غير متوفر حاليًا، احذفه للمتابعة',
  _K.clearCart: 'إفراغ السلة',
  _K.goToCheckout: 'متابعة الطلب',
  _K.pricesAtCheckout: 'تُحسب الرسوم والإجمالي عند المتابعة.',
  _K.checkoutTitle: 'مراجعة الطلب',
  _K.payCash: 'الدفع نقدًا عند الاستلام',
  _K.trackingTitle: 'أين طلبك',
  _K.trackingNotStarted:
      'يظهر موقع المندوب هنا عندما يكون الطلب في الطريق إليك.',
  _K.trackingUnavailable: 'موقع المندوب غير متاح حاليًا.',
  _K.trackingLastKnown: 'آخر موقع معروف',
  _K.trackingOnTheWay: 'المندوب في الطريق إليك',
  _K.trackingMapLabel: 'خريطة تبيّن موقع المندوب وعنوانك',
  _K.trackingMetersTpl: 'على بعد نحو {n} م في خط مستقيم',
  _K.trackingKilometersTpl: 'على بعد نحو {n} كم في خط مستقيم',
  _K.trackingEtaTpl: 'يصل خلال نحو {n} دقيقة',
  _K.trackingRoadMetersTpl: 'بقي نحو {n} م على الطريق',
  _K.trackingRoadKilometersTpl: 'بقي نحو {n} كم على الطريق',
  _K.mapZoomIn: 'تكبير الخريطة',
  _K.mapZoomOut: 'تصغير الخريطة',
  _K.mapSearch: 'ابحث عن شارع أو حي أو معلم',
  _K.mapSearchNone: 'لا نتائج. حرّك الخريطة إلى مكانك.',
  _K.mapSearchClear: 'مسح البحث',
  _K.mapNearTpl: 'قرب {place}',
  _K.trackingSecondsTpl: 'آخر تحديث قبل {n} ثانية',
  _K.trackingMinutesTpl: 'آخر تحديث قبل {n} دقيقة',
  _K.subtotal: 'المجموع الفرعي',
  _K.discount: 'الخصم',
  _K.deliveryFee: 'رسوم التوصيل',
  _K.serviceFee: 'رسوم الخدمة',
  _K.tax: 'الضريبة',
  _K.cashRounding: 'تقريب النقد',
  _K.total: 'الإجمالي',
  _K.placeOrder: 'تأكيد الطلب',
  _K.promoCode: 'رمز الخصم',
  _K.applyCode: 'تطبيق',
  _K.removeCode: 'إزالة الرمز',
  _K.promoOfferBetter:
      'عرض المتجر أفضل من هذا الرمز، فطُبِّق العرض. لا يُجمع خصمان.',
  _K.promoTooLarge: 'لا يمكن تطبيق الخصم لأنه يساوي المبلغ كله أو يزيد عليه. لا خصم على هذا الطلب.',
  _K.promoUnknown: 'هذا الرمز غير معروف.',
  _K.promoEnded: 'انتهى هذا الرمز أو أُوقف.',
  _K.promoExhausted: 'نفدت ميزانية هذا الرمز.',
  _K.promoNotApplicable: 'لا ينطبق هذا الرمز على هذا الطلب.',
  _K.promoUsed: 'استخدمتَ هذا الرمز من قبل بالعدد المسموح.',
  _K.promoStoreCourier: 'لا يعمل هذا الرمز في هذا المتجر لأنه يوصّل بموصّليه.',
  _K.storeOffersTpl: 'عروض المتجر: {names}',
  _K.discountNamedTpl: 'الخصم: {name}',
  _K.quoteChanged: 'تغيّرت الأسعار أو التوفر. راجع الإجمالي الجديد ثم أكّد.',
  _K.missingItemsTitle: 'إذا نفد منتج',
  _K.missingRemove: 'احذفه وأكمل الطلب',
  _K.missingAsk: 'اسألني أولًا',
  _K.missingCancel: 'ألغِ الطلب',
  _K.verifyToOrder: 'أكّد رقم جوالك لإتمام الطلب.',
  _K.orderPlacedTitle: 'تم إرسال طلبك',
  _K.orderTitle: 'تفاصيل الطلب',
  _K.orderNumberTpl: 'الطلب {ref}',
  _K.pinTitle: 'رمز التسليم',
  _K.pinShow: 'إظهار رمز التسليم',
  _K.pinNew: 'رمز جديد',
  _K.pinIssueLimit:
      'طلبت أكثر عدد مسموح من الرموز. تواصل مع الدعم لتأكيد التسليم.',
  _K.pinHint: 'أعطِ هذا الرمز للمندوب عند استلامك الطلب فقط، لا قبل ذلك.',
  _K.pinExpired: 'انتهت صلاحية الرمز. اطلب رمزًا جديدًا عند وصول المندوب.',
  _K.pinLocked: 'أُدخل رمز خاطئ مرات كثيرة. سيتواصل معك الدعم لتأكيد التسليم.',
  _K.pinConfirmed: 'تم تأكيد التسليم.',
  _K.noOrders: 'لا توجد طلبات بعد.',
  _K.backHome: 'العودة للرئيسية',
  _K.stWaitingForStore: 'بانتظار قبول المتجر',
  _K.stBeingPrepared: 'قيد التحضير',
  _K.stOnTheWay: 'في الطريق إليك',
  _K.stDelivered: 'تم التوصيل',
  _K.stCancelled: 'ملغي',
  _K.stRejected: 'اعتذر المتجر عن الطلب',
  _K.stNoResponse: 'لم يرد المتجر في الوقت المحدد',
  _K.stDeliveryFailed: 'تعذّر التوصيل',
  _K.stDeliveryProblem: 'مشكلة في التوصيل',
  _K.stActionRequired: 'مطلوب إجراء منك',
  _K.stCompletingPayment: 'جارٍ إتمام الدفع',
  _K.stRefundPending: 'ملغي: جارٍ رد المبلغ',
  _K.stRefundDone: 'ملغي: تم رد المبلغ',
  _K.stRefundFailed: 'ملغي: تعذّر رد المبلغ، سنتابع الأمر',
  _K.errCartFull: 'وصلت سلتك إلى الحد الأقصى من المنتجات.',
  _K.errInvalidSelection: 'اختر الخيارات المطلوبة.',
  _K.errItemUnavailable: 'أحد المنتجات لم يعد متوفرًا.',
  _K.prescriptionNotSold: 'يحتاج إلى وصفة طبية. لا يُباع في التطبيق.',
  _K.errInsufficientStock: 'الكمية المطلوبة غير متوفرة.',
  _K.errStoreClosed: 'المتجر مغلق الآن.',
  _K.errStoreCannotDeliver: 'لا يستطيع هذا المتجر توصيل الطلبات الآن.',
  _K.errStoreNotTakingOrders: 'لا يستطيع هذا المتجر استقبال الطلبات الآن.',
  _K.errStoreBusy: 'المتجر مشغول الآن. حاول بعد قليل.',
  _K.errStoreUnavailable: 'المتجر لا يستقبل الطلبات الآن.',
  _K.errOutsideArea: 'هذا العنوان خارج منطقة توصيل المتجر.',
  _K.errPaymentUnavailable: 'طريقة الدفع هذه غير متاحة لهذا الطلب الآن.',
  _K.errMinimumOrder: 'لم يصل طلبك إلى الحد الأدنى للمتجر.',
  _K.errCashLimit: 'لديك طلب نقدي قيد التنفيذ. انتظر حتى يُسلَّم.',
  _K.errCashReview:
      'الطلبات النقدية موقوفة على حسابك حتى يراجعها فريقنا. تواصل مع الدعم.',
  _K.errCashValueLimit: 'إجمالي هذا الطلب أعلى من حد الدفع نقدًا. يمكنك تقليل الطلب والمحاولة مرة أخرى.',
  _K.errCashFrequencyLimit:
      'وصلت إلى عدد الطلبات النقدية المتاح في هذه المدة. حاول مرة أخرى لاحقًا.',
  _K.errMissingPolicy: 'اختر ما نفعله إذا نفد منتج.',
  _K.errAddressLimit: 'وصلت إلى الحد الأقصى للعناوين.',
  _K.errInvalidLocation: 'الموقع غير صالح.',
  _K.errGone: 'لم يعد هذا متاحًا.',
  _K.errDeliveryNotReady: 'التوصيل غير متاح هنا بعد.',
  _K.reference: 'المرجع',
  _K.reviewTitle: 'قيّم طلبك',
  _K.yourReview: 'تقييمك',
  _K.rateOrder: 'تقييم الطلب',
  _K.editReview: 'تعديل التقييم',
  _K.storeRatingLabel: 'المتجر',
  _K.courierRatingLabel: 'المندوب (اختياري)',
  _K.clearCourierRating: 'بدون تقييم للمندوب',
  _K.commentLabel: 'تعليق (اختياري)',
  _K.reviewPrivacy: 'لا يظهر اسمك مع تقييمك. يقرأ المتجر تعليقك، وقد يظهر لعملاء آخرين. تقييم المندوب يراه فريقنا فقط.',
  _K.sendReview: 'إرسال التقييم',
  _K.saveReview: 'حفظ التعديلات',
  _K.pickStoreRating: 'اختر تقييمًا للمتجر',
  _K.reviewThanks: 'شكرًا على تقييمك',
  _K.reviewHidden: 'أخفى فريقنا هذا التقييم.',
  _K.starsOfTpl: '{n} من 5 نجوم',
  _K.reviewEditUntilTpl: 'يمكنك تعديله حتى {time}',
  _K.ratingSummaryTpl: 'التقييم {average} من 5، عدد التقييمات {count}',
  _K.errReviewWindow: 'انتهت مهلة تقييم هذا الطلب',
  _K.errReviewEditWindow: 'انتهت مهلة تعديل هذا التقييم',
  _K.errReviewsOff: 'التقييمات غير متاحة حاليًا',
  _K.errReviewNotPossible: 'لا يمكن تقييم هذا الطلب',
};

const _en = <_K, String>{
  _K.paysExactLine: 'You will pay the exact amount',
  _K.errCashTipRefunded:
      'This money is being returned to you, so it cannot also be a tip',
  _K.paysWithTitle: 'What will you pay with? (optional)',
  _K.paysWithUnknown: 'I do not know',
  _K.paysWithExact: 'The exact amount',
  _K.paysWithOther: 'Another amount',
  _K.paysWithAmount: 'Amount you will pay with',
  _K.paysWithTooLow: 'Enter an amount of at least the total',
  _K.paysWithLineTpl: 'You will pay with {amount}',
  _K.cashCardTitle: 'The cash you paid',
  _K.cashQuestionTpl: 'The courier recorded {amount}. Is it right?',
  _K.cashExtraQuestionTpl:
      'You paid {amount} more than the total. What was it?',
  _K.cashCorrect: 'Yes, it is right',
  _K.cashTip: 'A tip for the courier',
  _K.cashNotTip: 'Not a tip, I should get it back',
  _K.cashOtherAmount: 'I paid another amount',
  _K.cashPaidField: 'The amount you paid',
  _K.cashPaidInvalidTpl: 'Enter what you paid. It must differ from {amount}',
  _K.cashSend: 'Send',
  _K.cashSaved: 'Thank you, your answer was saved',
  _K.cashSaidCorrect: 'You said the recorded amount is right: {amount}',
  _K.cashSaidTip: 'You said the extra {amount} was a tip for the courier',
  _K.cashSaidNotTip:
      'You said the extra {amount} was not a tip. Wassel will check it',
  _K.cashSaidWrong: 'You said you paid {amount}. Wassel will check it',
  _K.errCashAnswerNotAvailable: 'The cash of this order cannot be answered',
  _K.errCashAlreadyAnswered: 'You already answered for this order',
  _K.errCashAnswerClosed: 'The time to answer for this order has passed',
  _K.errCashAnswerChanged:
      'The recorded amount changed. Check it and answer again',
  _K.errCashAnswerAmount: 'The amount you entered is not valid',
  _K.errPaysWithTooLow: 'The amount you will pay with is below the total',
  _K.errPaysWithTooHigh: 'The amount you will pay with is too large',
  _K.amTitle: 'The store cannot supply part of your order',
  _K.amRemovedTpl: 'removed (was {old})',
  _K.amReducedTpl: '{old} → {new}',
  _K.amReducedSpokenTpl: 'was {old}, now {new}',
  _K.amCurrentTotal: 'Current total',
  _K.amNewTotal: 'New total',
  _K.amCurrentDiscount: 'Discount now',
  _K.amNewDiscount: 'Discount after the change',
  _K.amDiscountSmaller: 'The discount gets smaller.',
  _K.amDiscountGone: 'The discount no longer applies.',
  _K.amAnswerByTpl: 'Answer before {time}.',
  _K.amIfCancel: 'If you do not answer by then, the order is cancelled.',
  _K.amIfRemove: 'If you do not answer by then, the missing items are removed and the order continues.',
  _K.amIfExpires: 'If you do not answer by then, the order is cancelled, because the time for the store to accept it ends at the same moment.',
  _K.amMinimum: 'If what remains is below the store’s minimum order, the order is cancelled, even if you accept.',
  _K.amAccept: 'Accept the change',
  _K.amDecline: 'Decline and cancel the order',
  _K.amDeclineTitle: 'Cancel the whole order?',
  _K.amDeclineBody: 'Declining the change cancels your whole order, not only the missing items.',
  _K.amDeclineConfirm: 'Yes, cancel the whole order',
  _K.amDeclineBack: 'Go back',
  _K.amTimeOver: 'The time to answer is over.',
  _K.amSheetStale: 'This is no longer the change on your order. Close this and read the order again.',
  _K.amNoAmounts: 'The amounts could not be loaded. Try again to answer.',
  _K.amGoneNotPending:
      'This change is no longer waiting for an answer. Check the order.',
  _K.amGoneChanged: 'The store proposed a different change. Nothing was answered: read the new one.',
  _K.amGoneDeadline: 'The time to answer this change has passed. Your answer was not recorded.',
  _K.amGoneAcceptance: 'The time for the store to accept this order has passed. Your answer was not recorded.',
  _K.amGoneState:
      'The order changed and your answer was not recorded. Check its status.',
  _K.closedDeclined: 'You declined the change, so the order was cancelled.',
  _K.closedNoAnswer:
      'The change was not answered in time, so the order was cancelled.',
  _K.closedCancelPolicy: 'Some items were out of stock, and you chose to cancel the order in that case.',
  _K.closedNothing: 'The store could not supply any of the items, so the order was cancelled.',
  _K.closedMinimum: 'What the store could supply was below the minimum order, so the order was cancelled.',
  _K.ntOrderRevised:
      'The store changed your order because some items are not available.',
  _K.ntAmendmentRequested:
      'The store needs your answer about a change to your order.',
  _K.phone: 'Mobile number',
  _K.phoneHint: '77x xxx xxx',
  _K.password: 'Password',
  _K.passwordRule: 'At least 10 characters',
  _K.name: 'Name',
  _K.signIn: 'Sign in',
  _K.signInTitle: 'Welcome back',
  _K.noAccount: 'No account? Create one',
  _K.register: 'Create account',
  _K.registerTitle: 'New account',
  _K.haveAccount: 'Have an account? Sign in',
  _K.forgotPassword: 'Forgot your password?',
  _K.resetTitle: 'Reset password',
  _K.resetIntro:
      'Enter your mobile number and we will send a code if it is registered.',
  _K.sendCode: 'Send code',
  _K.resendCode: 'Resend code',
  _K.code: 'Verification code',
  _K.codeSent: 'We sent a code to your phone.',
  _K.newPassword: 'New password',
  _K.savePassword: 'Save password',
  _K.passwordChanged: 'Password changed. Sign in with it.',
  _K.verifyTitle: 'Confirm your number',
  _K.verifyIntro: 'Enter the 6-digit code we sent to your phone.',
  _K.verifyNoCodeYet: 'Request a code to confirm your number.',
  _K.confirm: 'Confirm',
  _K.signOut: 'Sign out',
  _K.signOutConfirm: 'Sign out of this account?',
  _K.retry: 'Try again',
  _K.loadFailed: 'Your account could not be loaded.',
  _K.homeComingSoon: 'Browsing stores is coming soon.',
  _K.required: 'Required',
  _K.codeFormat: 'The code has 6 digits',
  _K.mfaNotSupported:
      'This account needs extra verification and cannot use this app.',
  _K.welcome: 'Hello {name}',
  _K.errInvalidCredentials: 'The mobile number or password is not correct.',
  _K.errSuspended: 'This account is suspended. Contact support.',
  _K.errClientNotAllowed: 'This account cannot use the customer app.',
  _K.errPhoneTaken:
      'This number is already registered. Sign in or reset your password.',
  _K.errWeakPassword: 'This password is too weak. Choose a longer one without your phone number.',
  _K.errInvalidPhone: 'The mobile number is not valid.',
  _K.errValidation: 'Check what you entered.',
  _K.errRateLimited: 'Too many attempts. Wait a moment and try again.',
  _K.errOrderHourly:
      'You placed many orders in a short time. Try again in an hour.',
  _K.errResendTooSoon: 'Wait a moment before asking for a new code.',
  _K.errOtpLimit: 'You have asked for too many codes. Try again later.',
  _K.errVerificationFailed: 'The code is wrong or has expired.',
  _K.errOffline: 'No internet connection. Check it and try again.',
  _K.errSessionEnded: 'Your session ended. Sign in again.',
  _K.errGeneric: 'Something went wrong.',
  _K.navHome: 'Home',
  _K.navOrders: 'Orders',
  _K.navSearch: 'Search',
  _K.searchMenu: 'Search the menu',
  _K.clearSearch: 'Clear search',
  _K.noResultsTitle: 'No results',
  _K.noProductFound: 'Nothing with this name in this store. Try another word.',
  _K.fromPriceTpl: 'From {amount}',
  _K.increase: 'Increase quantity',
  _K.decrease: 'Decrease quantity',
  _K.orderItems: 'Items',
  _K.orderSummary: 'Payment summary',
  _K.stReadyFinding: 'Ready, finding a courier',
  _K.stReadyAssigned: 'Ready, the courier is on the way to the store',
  _K.stepSent: 'Sent',
  _K.stepPreparing: 'Preparing',
  _K.stepOnTheWay: 'On the way',
  _K.stepDelivered: 'Delivered',
  _K.later: 'Later',
  _K.verifyBanner: 'Confirm your number to place orders.',
  _K.verifyNow: 'Confirm number',
  _K.deliverTo: 'Deliver to',
  _K.changeAddress: 'Change',
  _K.noAddressTitle: 'Where should we deliver?',
  _K.noAddressBody: 'Add a delivery address to see stores near you.',
  _K.addAddress: 'Add address',
  _K.notCovered: 'We don\'t deliver to this address yet.',
  _K.noStores: 'No stores deliver here yet.',
  _K.openNowTitle: 'Open now',
  _K.fourStars: '4 stars and more',
  _K.storesTitle: 'Stores',
  _K.noMatchingStores: 'No store matches these filters.',
  _K.clearFilters: 'Clear filters',
  _K.nothingOpen:
      'No store is open right now. Choose a kind to see its stores.',
  _K.activeOrder: 'Order in progress',
  _K.loadingMore: 'Loading more',
  _K.searchHint: 'Search stores and products',
  _K.searchPrompt:
      'Type at least two letters of a store, a product or its description.',
  _K.recentSearches: 'Recent searches',
  _K.clearRecentSearches: 'Clear',
  _K.noSearchResults: 'Nothing at this address matches your search.',
  _K.moreMatches: 'More matching products in this store',
  _K.errSearchQuery: 'Try another search: 2 letters or more, 6 words at most.',
  _K.errSearchTimeout:
      'The search took too long. Try a longer or different word.',
  _K.opensTodayTpl: 'Opens at {time}',
  _K.opensTomorrowTpl: 'Opens tomorrow at {time}',
  _K.opensOnTpl: 'Opens {day} at {time}',
  _K.sunday: 'Sunday',
  _K.monday: 'Monday',
  _K.tuesday: 'Tuesday',
  _K.wednesday: 'Wednesday',
  _K.thursday: 'Thursday',
  _K.friday: 'Friday',
  _K.saturday: 'Saturday',
  _K.chooseMarket:
      'More than one service area covers this address. Choose one:',
  _K.storeOpen: 'Open',
  _K.storeBusy: 'Busy now',
  _K.storeClosedNow: 'Closed now',
  _K.storeTemporarilyClosed: 'Temporarily closed',
  _K.storeUnavailableShort: 'Unavailable',
  _K.prepTimeTpl: 'Prep {n} min',
  _K.instructionsTitle: 'Instructions for the courier (optional)',
  _K.callOnArrival: 'Call on arrival',
  _K.doNotRing: "Don't ring the bell",
  _K.freeDelivery: 'Free delivery',
  _K.deliveryCostTpl: 'Delivery {amount}',
  _K.minimumOrderTpl: 'Minimum order {amount}',
  _K.viewCartTpl: 'Cart ({n})',
  _K.myOrders: 'My orders',
  _K.notifications: 'Notifications',
  _K.markAllRead: 'Mark all as read',
  _K.noNotifications: 'No notifications yet.',
  _K.ntOrderAccepted: 'The store accepted your order and is preparing it.',
  _K.ntOrderRejected: 'The store could not take your order.',
  _K.ntOrderExpired:
      'The store did not respond in time, so your order was cancelled.',
  _K.ntOrderCancelled: 'Your order was cancelled.',
  _K.ntOrderOnTheWay: 'Your order is on the way.',
  _K.ntOrderDelivered: 'Your order was delivered. Enjoy!',
  _K.ntOrderNotDelivered: 'Your order could not be delivered.',
  _K.ntCourierMessage: 'The courier wrote to you.',
  _K.yourCourier: 'Your courier',
  _K.ntSupportReplied: 'Support replied to your ticket.',
  _K.ntSupportResolved: 'Support resolved your ticket.',
  _K.ntStoreApproved: 'Your store was approved.',
  _K.ntStoreRejected: 'Your store application was not approved.',
  _K.ntCourierApproved: 'Your courier application was approved.',
  _K.ntCourierRejected: 'Your courier application was not approved.',
  _K.ntCourierSuspended: 'Your courier account was suspended.',
  _K.ntCourierReinstated: 'Your courier account was reactivated.',
  _K.ntContactChanged: 'The phone number or email of your account was changed. If this was not you, contact support.',
  _K.ntMfaReset: 'Support removed the second sign-in step of your account.',
  _K.ntMfaEnabled: 'A second sign-in step was added to your account.',
  _K.ntMfaDisabled: 'The second sign-in step of your account was turned off.',
  _K.ntRecoveryCodes: 'The recovery codes of your account were replaced.',
  _K.addressesTitle: 'Delivery addresses',
  _K.defaultAddress: 'Default',
  _K.newAddressTitle: 'New address',
  _K.addressLabel: 'Label (for example: Home)',
  _K.addressDetails: 'Directions and the nearest landmark',
  _K.optionalField: 'optional',
  _K.fieldRegion: 'Governorate / region',
  _K.fieldCity: 'City',
  _K.fieldDistrict: 'District',
  _K.fieldStreet: 'Street',
  _K.fieldBuilding: 'Building',
  _K.fieldFloor: 'Floor',
  _K.fieldUnit: 'Apartment / unit',
  _K.fieldPostalCode: 'Postal code',
  _K.fieldLandmark: 'Nearby landmark',
  _K.courierNotes: 'Notes for the courier (optional)',
  _K.chooseOnMap: 'Choose on the map',
  _K.adjustOnMap: 'Adjust on the map',
  _K.mapPickerTitle: 'Delivery location',
  _K.mapPickerLabel: 'Map: move it to put the pin on the delivery location',
  _K.outsideDelivery:
      'This location is outside our delivery area. Choose another one.',
  _K.outsideMovePin:
      'Outside our delivery area. Move the pin to another place.',
  _K.farAway:
      'This address is far from where you are now. Is it the right one?',
  _K.mapHint: 'Move the map until the pin is on the delivery location.',
  _K.mapConfirm: 'Confirm this location',
  _K.mapLoadFailed:
      'The map could not load. You can go back and use your current location.',
  _K.mapLocationOutside:
      'Your current location is outside the area the map covers.',
  _K.mapPointOutside: 'This location is outside the area the map covers.',
  _K.mapPreviewLabel: 'Map showing the chosen location',
  _K.useMyLocation: 'Use my current location',
  _K.useDevLocation: 'Development location (Aden, Crater)',
  _K.locationCaptured: 'Location set',
  _K.locationNeeded: 'Set the location first',
  _K.saveAddress: 'Save address',
  _K.detailsRule: 'At least 5 characters',
  _K.locServicesOff: 'Location is turned off. Turn it on and try again.',
  _K.locDenied: 'Location permission was not granted.',
  _K.locDeniedForever:
      'Location access is blocked. Allow it in the app settings.',
  _K.locUnavailable: 'Your location could not be found. Try again.',
  _K.allCategories: 'All',
  _K.noProducts: 'No products available.',
  _K.storeNotTakingOrders:
      'This store is not taking orders now; you can still browse.',
  _K.addToCart: 'Add to cart',
  _K.chooseOne: 'Choose one',
  _K.chooseRangeTpl: 'Choose {min} to {max}',
  _K.chooseUpToTpl: 'Optional, up to {max}',
  _K.unavailable: 'Unavailable',
  _K.quantity: 'Quantity',
  _K.replaceCartTitle: 'Start a new cart?',
  _K.replaceCartBody:
      'Your cart has items from another store. Remove them and add this item?',
  _K.replaceCartConfirm: 'New cart',
  _K.cartAddressTitle: 'Your cart cannot be delivered there',
  _K.cartAddressBody: 'The store in your cart does not deliver to the new address. Keep the previous address or empty the cart.',
  _K.keepAddress: 'Previous address',
  _K.emptyCart: 'Empty cart',
  _K.errAddressOtherMarket:
      'This store is outside the service area of your address.',
  _K.errMarketUnavailable: 'The chosen service area does not deliver to this address. Choose another area or address.',
  _K.cancel: 'Cancel',
  _K.cancelOrder: 'Cancel order',
  _K.cancelOrderTitle: 'Cancel this order?',
  _K.cancelOrderNoFee: 'There is no fee for cancelling.',
  _K.cancelOrderConfirm: 'Yes, cancel it',
  _K.keepOrder: 'Keep order',
  _K.cancelAccepted: 'The store has already accepted your order, so it can no longer be cancelled here. Contact support if you need help.',
  _K.cancelChanged: 'The order changed and was not cancelled. Check its status, and contact support if you need help.',
  _K.addedToCart: 'Added to your cart',
  _K.cartTitle: 'Your cart',
  _K.cartEmpty: 'Your cart is empty.',
  _K.browseStores: 'Browse stores',
  _K.remove: 'Remove',
  _K.itemUnavailable: 'Not available now; remove it to continue',
  _K.clearCart: 'Empty the cart',
  _K.goToCheckout: 'Checkout',
  _K.pricesAtCheckout: 'Fees and the total are calculated at checkout.',
  _K.checkoutTitle: 'Review your order',
  _K.payCash: 'Cash on delivery',
  _K.trackingTitle: 'Where your order is',
  _K.trackingNotStarted:
      "The courier's position appears here once your order is on the way.",
  _K.trackingUnavailable: "The courier's position is not available right now.",
  _K.trackingLastKnown: 'Last known position',
  _K.trackingOnTheWay: 'The courier is on the way to you',
  _K.trackingMapLabel: 'Map showing the courier and your address',
  _K.trackingMetersTpl: 'About {n} m away in a straight line',
  _K.trackingKilometersTpl: 'About {n} km away in a straight line',
  _K.trackingEtaTpl: 'Arrives in about {n} min',
  _K.trackingRoadMetersTpl: 'About {n} m of road left',
  _K.trackingRoadKilometersTpl: 'About {n} km of road left',
  _K.mapZoomIn: 'Zoom in',
  _K.mapZoomOut: 'Zoom out',
  _K.mapSearch: 'Search for a street, area or landmark',
  _K.mapSearchNone: 'Nothing found. Move the map to your place.',
  _K.mapSearchClear: 'Clear the search',
  _K.mapNearTpl: 'Near {place}',
  _K.trackingSecondsTpl: 'Updated {n} s ago',
  _K.trackingMinutesTpl: 'Updated {n} min ago',
  _K.subtotal: 'Subtotal',
  _K.discount: 'Discount',
  _K.deliveryFee: 'Delivery fee',
  _K.serviceFee: 'Service fee',
  _K.tax: 'Tax',
  _K.cashRounding: 'Cash rounding',
  _K.total: 'Total to pay',
  _K.placeOrder: 'Place order',
  _K.promoCode: 'Promo code',
  _K.applyCode: 'Apply',
  _K.removeCode: 'Remove code',
  _K.promoOfferBetter: 'The store’s offer is worth more than this code, so the offer applies. Discounts are not combined.',
  _K.promoTooLarge: 'The discount would cover the whole amount or more, so this order has no discount.',
  _K.promoUnknown: 'This code is not known.',
  _K.promoEnded: 'This code has ended or was stopped.',
  _K.promoExhausted: 'This code has run out.',
  _K.promoNotApplicable: 'This code does not apply to this order.',
  _K.promoUsed: 'You have already used this code as often as allowed.',
  _K.promoStoreCourier:
      'This code does not work at this store because it uses its own couriers.',
  _K.storeOffersTpl: 'Store offers: {names}',
  _K.discountNamedTpl: 'Discount: {name}',
  _K.quoteChanged:
      'Prices or availability changed. Check the new total, then confirm.',
  _K.missingItemsTitle: 'If an item is out of stock',
  _K.missingRemove: 'Remove it and continue',
  _K.missingAsk: 'Ask me first',
  _K.missingCancel: 'Cancel the order',
  _K.verifyToOrder: 'Confirm your number to place the order.',
  _K.orderPlacedTitle: 'Order placed',
  _K.orderTitle: 'Order details',
  _K.orderNumberTpl: 'Order {ref}',
  _K.pinTitle: 'Delivery code',
  _K.pinShow: 'Show my delivery code',
  _K.pinNew: 'New code',
  _K.pinIssueLimit: 'You have asked for the most codes allowed. Contact support to confirm the handover.',
  _K.pinHint: 'Give this code to the courier only when you receive your order.',
  _K.pinExpired:
      'The code has expired. Ask for a new one when the courier arrives.',
  _K.pinLocked:
      'Too many wrong codes. Support will contact you to confirm the handover.',
  _K.pinConfirmed: 'Handover confirmed.',
  _K.noOrders: 'No orders yet.',
  _K.backHome: 'Back to home',
  _K.stWaitingForStore: 'Waiting for the store',
  _K.stBeingPrepared: 'Being prepared',
  _K.stOnTheWay: 'On the way',
  _K.stDelivered: 'Delivered',
  _K.stCancelled: 'Cancelled',
  _K.stRejected: 'Declined by the store',
  _K.stNoResponse: 'The store did not respond in time',
  _K.stDeliveryFailed: 'Delivery failed',
  _K.stDeliveryProblem: 'Delivery problem',
  _K.stActionRequired: 'Action needed',
  _K.stCompletingPayment: 'Completing payment',
  _K.stRefundPending: 'Cancelled: refund in progress',
  _K.stRefundDone: 'Cancelled: refunded',
  _K.stRefundFailed: 'Cancelled: the refund failed, we are following up',
  _K.errCartFull: 'Your cart is full.',
  _K.errInvalidSelection: 'Choose the required options.',
  _K.errItemUnavailable: 'An item is no longer available.',
  _K.prescriptionNotSold: 'Needs a prescription. Not sold in the app.',
  _K.errInsufficientStock: 'Not enough in stock.',
  _K.errStoreClosed: 'The store is closed now.',
  _K.errStoreCannotDeliver: 'This store cannot deliver orders right now.',
  _K.errStoreNotTakingOrders: 'This store cannot take orders right now.',
  _K.errStoreBusy: 'The store is busy now. Try again shortly.',
  _K.errStoreUnavailable: 'The store is not taking orders now.',
  _K.errOutsideArea: 'This address is outside the store\'s delivery area.',
  _K.errPaymentUnavailable:
      'This way of paying is not available for this order now.',
  _K.errMinimumOrder: 'Your order is below the store\'s minimum.',
  _K.errCashLimit:
      'You already have an active cash order. Wait until it is delivered.',
  _K.errCashReview: 'Cash orders are paused on your account until our team reviews it. Contact support.',
  _K.errCashValueLimit: 'This total is above the limit for paying cash. You can reduce your order and try again.',
  _K.errCashFrequencyLimit: 'You have reached the number of cash orders available for this period. Try again later.',
  _K.errMissingPolicy: 'Choose what to do if an item is out of stock.',
  _K.errAddressLimit: 'You have reached the address limit.',
  _K.errInvalidLocation: 'The location is not valid.',
  _K.errGone: 'This is no longer available.',
  _K.errDeliveryNotReady: 'Delivery is not available here yet.',
  _K.reference: 'reference',
  _K.reviewTitle: 'Rate your order',
  _K.yourReview: 'Your review',
  _K.rateOrder: 'Rate order',
  _K.editReview: 'Edit review',
  _K.storeRatingLabel: 'Store',
  _K.courierRatingLabel: 'Courier (optional)',
  _K.clearCourierRating: 'No courier rating',
  _K.commentLabel: 'Comment (optional)',
  _K.reviewPrivacy: 'Your name is never shown with your review. The store can read your comment, and it may be shown to other customers. Only our team sees the courier rating.',
  _K.sendReview: 'Send review',
  _K.saveReview: 'Save changes',
  _K.pickStoreRating: 'Choose a store rating',
  _K.reviewThanks: 'Thanks for your review',
  _K.reviewHidden: 'Our team has hidden this review.',
  _K.starsOfTpl: '{n} of 5 stars',
  _K.reviewEditUntilTpl: 'You can edit it until {time}',
  _K.ratingSummaryTpl: 'Rated {average} out of 5, {count} reviews',
  _K.errReviewWindow: 'The time to review this order has passed',
  _K.errReviewEditWindow: 'This review can no longer be edited',
  _K.errReviewsOff: 'Reviews are not available right now',
  _K.errReviewNotPossible: 'This order cannot be reviewed',
};

class _AppStringsDelegate extends LocalizationsDelegate<AppStrings> {
  const _AppStringsDelegate();

  @override
  bool isSupported(Locale locale) => ['ar', 'en'].contains(locale.languageCode);

  @override
  Future<AppStrings> load(Locale locale) async => AppStrings.forLocale(locale);

  @override
  bool shouldReload(_AppStringsDelegate old) => false;
}
